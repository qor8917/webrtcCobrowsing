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
import 'ringing.dart';
import 'screen_share.dart';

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
  late final _share = ScreenShare(Platform.isAndroid ? AndroidScreen(explainMarks: _explainMarks) : IosScreen(), _tell);

  late final _ringing = Ringing(_tell);

  void _tell(Map<String, Object?> message) => _web?.runJavaScript('window.cobrowseApp?.(${jsonEncode(message)})');

  Future<bool> _explainMarks() async =>
      mounted &&
      (await showDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
              title: const Text('상대가 그린 표시도 볼까요?'),
              content: const Text('다른 앱을 쓰는 동안에도 상대가 짚어 주는 곳이 화면에 보여요. 다음 화면의 목록에서 ‘상담 전화’를 찾아 켠 뒤 뒤로 돌아오세요.'),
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
    final params = WebViewPlatform.instance is WebKitWebViewPlatform
        ? WebKitWebViewControllerCreationParams(allowsInlineMediaPlayback: true, mediaTypesRequiringUserAction: const {})
        : const PlatformWebViewControllerCreationParams();
    final web = WebViewController.fromPlatformCreationParams(params, onPermissionRequest: _allow);
    await web.setJavaScriptMode(JavaScriptMode.unrestricted);
    await web.setUserAgent('${await web.getUserAgent() ?? ''} CobrowseApp/1');
    if (Platform.isAndroid) {
      // the page offers sharing where it finds this (web/app-screen.js)
      await web.addJavaScriptChannel('CobrowseApp', onMessageReceived: (m) {
        final message = jsonDecode(m.message) as Map<String, Object?>;
        message['type'] == 'ring-hello' ? _ringing.hello(message) : _share.onMessage(message);
      });
    }
    final platform = web.platform;
    if (platform is AndroidWebViewController) {
      await platform.setMediaPlaybackRequiresUserGesture(false); // the other side's voice, without a tap first
      await platform.setGeolocationPermissionsPromptCallbacks(
        onShowPrompt: (_) async => GeolocationPermissionsResponse(allow: await Permission.locationWhenInUse.request().isGranted, retain: false),
      );
    }
    await web.setNavigationDelegate(
      NavigationDelegate(
        onNavigationRequest: (r) {
          final to = Uri.tryParse(r.url);
          if (!r.isMainFrame || (to != null && sameServer(to, widget.start))) return NavigationDecision.navigate;
          if (to != null && (to.scheme == 'https' || to.scheme == 'http')) launchUrl(to, mode: LaunchMode.externalApplication);
          return NavigationDecision.prevent;
        },
        onPageStarted: (_) => _share.pageLeft(),
        onPageFinished: (url) {
          final home = homeOf(Uri.parse(url));
          if (home != null && !_failed) widget.onHome(home);
        },
        onWebResourceError: (e) {
          if ((e.isForMainFrame ?? false) && mounted) setState(() => _failed = true);
        },
      ),
    );
    Uri? answered;
    if (Platform.isAndroid) {
      final call = await _ringing.start((call) {
        final page = callPage(widget.start, call);
        if (page != null) web.loadRequest(page);
      });
      if (call != null) answered = callPage(widget.start, call);
    }
    await web.loadRequest(answered ?? widget.start);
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
    final got = await wanted.cast<Permission>().request();
    return got.values.every((s) => s.isGranted) ? request.grant() : request.deny();
  }

  // the phone's back button goes back in the page; the call page itself asks before it is left
  Future<void> _back() async {
    final web = _web;
    if (web != null && !_failed && await web.canGoBack()) return web.goBack();
    await SystemNavigator.pop();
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
          const Text('서버에 연결할 수 없어요. Tailscale이 켜져 있는지 확인해 주세요.', textAlign: TextAlign.center),
          const SizedBox(height: 16),
          FilledButton(onPressed: onRetry, child: const Text('다시 연결')),
          TextButton(onPressed: onReset, child: const Text('주소 다시 입력')),
        ],
      ),
    ),
  );
}
