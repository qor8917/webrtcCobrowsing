import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'address.dart';
import 'permissions.dart';
import 'phone_settings.dart';
import 'ringing.dart';
import 'screen_share.dart';
import 'settings_page.dart';
import 'sound.dart';

/// The calling and call pages (web/), as the browser shows them. Only our own server's.
class WebPage extends StatefulWidget {
  const WebPage({super.key, required this.start, required this.onHome, required this.onReset});
  final Uri start;
  final void Function(Uri home) onHome;
  final VoidCallback onReset;

  @override
  State<WebPage> createState() => _WebPageState();
}

class _WebPageState extends State<WebPage> {
  WebViewController? _web;
  bool _failed = false;
  late final _share = ScreenShare(
    Platform.isAndroid
        ? AndroidScreen(explainMarks: _explainMarks, note: (detail) => _tell({'type': 'trouble', 'detail': detail}), sends: (detail) => _tell({'type': 'sends', 'detail': detail}))
        : IosScreen(note: (detail) => _tell({'type': 'trouble', 'detail': detail}), sends: (detail) => _tell({'type': 'sends', 'detail': detail})),
    _tell,
  );

  late final _ringing = Ringing(_tell, iPhone: Platform.isIOS);
  late final _sound = Sound(_tell);

  late final _settings = PhoneSettings<Permission>(
    {'camera': Permission.camera, 'microphone': Permission.microphone, if (Platform.isAndroid) 'overlay': Permission.systemAlertWindow, 'location': Permission.locationWhenInUse},
    never: [if (Platform.isIOS) 'overlay'],
    look: (kind) => kind.isGranted,
    ask: (kind) async {
      final since = Stopwatch()..start();
      if (kind == Permission.systemAlertWindow) {
        await questions.ask(kind.request);
        return (refusedForGood: false, took: since.elapsed); // its question is a settings page already
      }
      final answer = (await askPhone([kind]))[kind]!;
      return (refusedForGood: answer.refusedForGood, took: since.elapsed);
    },
    openSettings: openSettingsFor,
    tell: _tell,
  );

  void _tell(Map<String, Object?> message) => _web?.runJavaScript('window.cobrowseApp?.(${jsonEncode(message)})');

  Future<bool> _explainMarks() async =>
      mounted &&
      (await showDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
              title: const Text('상대가 그린 표시도 볼까요?'),
              content: const Text('다른 앱을 쓰는 동안에도 상대가 짚어 주는 곳이 화면에 보여요. 다음 화면의 목록에서 ‘상담 전화’를 찾아 켠 뒤 뒤로 돌아오세요. 켜지 않으면 상대는 화면에 표시할 수 없어요.'),
              actions: [
                TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('나중에')),
                FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('설정 열기')),
              ],
            ),
          ) ??
          false);

  @override
  void initState() {
    super.initState();
    _open();
  }

  Future<void> _open() async {
    final params = WebViewPlatform.instance is WebKitWebViewPlatform ? WebKitWebViewControllerCreationParams(allowsInlineMediaPlayback: true, mediaTypesRequiringUserAction: const {}) : const PlatformWebViewControllerCreationParams();
    final web = WebViewController.fromPlatformCreationParams(params, onPermissionRequest: _allow);
    await web.setJavaScriptMode(JavaScriptMode.unrestricted);
    await web.setUserAgent('${await web.getUserAgent() ?? ''} CobrowseApp/6');
    // the page offers sharing where it finds this (web/app-screen.js)
    await web.addJavaScriptChannel(
      'CobrowseApp',
      onMessageReceived: (m) {
        final message = jsonDecode(m.message) as Map<String, Object?>;
        switch (message['type']) {
          case 'ring-hello':
            _ringing.hello(message);
          case 'open-settings':
            openSettingsFor(message['what'] as String?);
          case 'bell' || 'tone' || 'sound-look':
            _sound.onMessage(message);
          case 'settings-look' || 'settings-change':
            _settings.onMessage(message);
          default:
            _share.onMessage(message);
        }
      },
    );
    final platform = web.platform;
    if (platform is AndroidWebViewController) {
      // a customer's page has three sizes of its own (web/zoom.js), whatever the phone is set to
      if (widget.start.queryParameters['as'] != 'agent') await platform.setTextZoom(100);
      await platform.setMediaPlaybackRequiresUserGesture(false); // the other side's voice, without a tap first
      await platform.setGeolocationPermissionsPromptCallbacks(onShowPrompt: (_) async => GeolocationPermissionsResponse(allow: (await askPhone([Permission.locationWhenInUse]))[Permission.locationWhenInUse]!.granted, retain: false));
    }
    await web.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (r) {
          final to = Uri.tryParse(r.url);
          if (!r.isMainFrame || (to != null && sameServer(to, widget.start))) return NavigationDecision.navigate;
          if (to != null && (to.scheme == 'https' || to.scheme == 'http')) launchUrl(to, mode: LaunchMode.externalApplication);
          return NavigationDecision.prevent;
        },
        onPageStarted: (_) {
          _share.pageLeft();
          _sound.pageLeft();
        },
        onPageFinished: (url) {
          final home = homeOf(Uri.parse(url));
          if (home != null && !_failed) widget.onHome(home);
        },
        onWebResourceError: (e) {
          if ((e.isForMainFrame ?? false) && mounted) setState(() => _failed = true);
        },
      ),
    );
    final call = await _ringing.start((call) {
      final page = callPage(widget.start, call);
      if (page != null) web.loadRequest(page);
    });
    await web.loadRequest((call == null ? null : callPage(widget.start, call)) ?? widget.start);
    if (mounted) setState(() => _web = web);
  }

  @override
  void dispose() {
    _share.pageLeft();
    super.dispose();
  }

  // the page asks for camera and microphone: the phone's own question comes first
  Future<void> _allow(WebViewPermissionRequest request) async {
    const known = {WebViewPermissionResourceType.camera: Permission.camera, WebViewPermissionResourceType.microphone: Permission.microphone};
    final wanted = request.types.map((t) => known[t]).toList();
    if (wanted.contains(null)) return request.deny();
    var allowed = false;
    try {
      allowed = await _media.allow(wanted.cast<Permission>());
    } catch (e) {
      debugPrint('camera and microphone: $e'); // the page must have an answer
    }
    await (allowed ? request.grant() : request.deny());
    if (!allowed || !isCall(await _web?.currentUrl())) return;
    // without it Android silences and then stops the app a few seconds after the person looks at another one
    await _share.callOn().catchError((Object e) => debugPrint('call goes on: $e'));
  }

  final _media = MediaAnswers<Permission>(ask: (kinds) async => (await askPhone(kinds)).map((k, a) => MapEntry(k, a.granted)), look: (kind) => kind.isGranted);

  // the phone's back button: the page knows what is open in it. Pages seen before are not gone back to: a login, a call that is over
  Future<void> _back() async {
    final web = _web;
    if (web == null || _failed) return SystemNavigator.pop();
    Object answer = '';
    try {
      answer = await web.runJavaScriptReturningResult('window.cobrowseBack?.() ?? ""').timeout(const Duration(seconds: 1));
    } catch (e) {
      debugPrint('back: $e'); // a page that hangs must not keep anyone in
    }
    if (!staysOnBack(answer)) await SystemNavigator.pop();
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: false,
    onPopInvokedWithResult: (_, _) => _back(),
    child: Scaffold(
      body: SafeArea(
        child: switch ((_web, _failed)) {
          (_, true) => _Trouble(
            onRetry: () {
              setState(() => _failed = false);
              _web?.loadRequest(widget.start);
            },
            onReset: widget.onReset,
          ),
          (final web?, _) => WebViewWidget(controller: web),
          _ => const SizedBox.shrink(),
        },
      ),
    ),
  );
}

class _Trouble extends StatelessWidget {
  const _Trouble({required this.onRetry, required this.onReset});
  final VoidCallback onRetry, onReset;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text('서버에 연결할 수 없어요. 인터넷 연결을 확인하고 다시 연결해 주세요.', textAlign: TextAlign.center),
          const SizedBox(height: 16),
          FilledButton(onPressed: onRetry, child: const Text('다시 연결')),
          TextButton(onPressed: onReset, child: const Text('주소 다시 입력')),
        ],
      ),
    ),
  );
}
