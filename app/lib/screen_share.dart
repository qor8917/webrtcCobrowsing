import 'dart:async';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'package:permission_handler/permission_handler.dart';

import 'permissions.dart';

/// Capturing the phone's screen and sending it, apart from when to do what.
abstract interface class PhoneScreen {
  /// Asks the person; false when they say no. [onEnded]: they ended it outside of the app.
  Future<bool> capture({required void Function() onEnded});

  /// A new connection for what is captured, in place of the last one. Returns its offer.
  Future<String> connect({required void Function() onUp, required void Function() onLost});
  Future<void> answer(String sdp);

  /// What the other side draws, over whatever app is open.
  Future<void> mark(Map<String, Object?> mark);
  Future<void> release();

  /// The call has the microphone or the camera now: it goes on in another app, shared or not.
  Future<void> callOn();

  /// The page of the call is gone: microphone and camera need not go on in another app.
  Future<void> callOver();
}

/// The other half of web/app-screen.js: the page carries the offer and the answer, the picture goes from here to Janus.
class ScreenShare {
  ScreenShare(this._phone, this._tell, {this.retryDelay = const Duration(seconds: 1), this.patience = const Duration(seconds: 3), this.letGo = const Duration(milliseconds: 500)});
  final PhoneScreen _phone;
  final void Function(Map<String, Object?> message) _tell;
  final Duration retryDelay;
  final Duration patience;
  final Duration letGo; // the other side gets the face back in this time, before the screen's connection is closed

  int _run = 0; // which share is on; 0 when none is
  int _last = 0;
  int _failures = 0;
  Future<void> _asking = Future.value(); // the phone's question, which stays open when the share is taken back meanwhile

  Future<void> onMessage(Map<String, Object?> m) async {
    switch (m['type']) {
      case 'screen-start':
        await _start();
      case 'screen-answer':
        if (_run != 0) await _phone.answer(m['sdp']! as String);
      case 'screen-again':
        if (_run != 0) await _connect(_run);
      case 'mark':
        if (_run != 0) await _phone.mark(m);
      case 'screen-stop':
        await _end(_run);
    }
  }

  /// The page of a call was just allowed microphone or camera.
  Future<void> callOn() => _phone.callOn();

  /// The page of the call is gone, and the call with it.
  Future<void> pageLeft() async {
    if (_run != 0) {
      _run = 0;
      await _phone.release();
    }
    await _phone.callOver();
  }

  Future<void> _start() async {
    if (_run != 0) return;
    final run = _run = ++_last;
    _failures = 0;
    final before = _asking, done = Completer<void>();
    _asking = done.future;
    try {
      await before;
      if (run != _run) return;
      final allowed = await _phone.capture(onEnded: () => _end(run));
      if (run != _run) return await _phone.release(); // left while the phone was asking
      if (!allowed) return await _end(run, 'denied');
      await _connect(run);
    } catch (e) {
      if (run == _run) _tell({'type': 'trouble', 'detail': '$e'});
      await _end(run, 'failed');
    } finally {
      done.complete();
    }
  }

  Future<void> _connect(int run) async {
    try {
      final sdp = await _phone.connect(
        onUp: () {
          if (run != _run) return;
          _failures = 0;
          _tell({'type': 'on'});
        },
        onLost: () => _lost(run),
      );
      if (run == _run) _tell({'type': 'offer', 'sdp': sdp});
    } catch (e) {
      await _end(run, 'failed');
    }
  }

  Future<void> _lost(int run) async {
    if (run != _run) return;
    if (++_failures > 10) return _end(run, 'failed');
    await Future<void>.delayed(retryDelay);
    if (run == _run) await _connect(run);
  }

  Future<void> _end(int run, [String? why]) async {
    if (run == 0 || run != _run) return;
    _run = 0;
    _tell({'type': 'off', 'why': ?why});
    final released = _release();
    _asking = Future.wait([_asking, released]); // the next share waits for it
    await released;
  }

  Future<void> _release() async {
    await Future<void>.delayed(letGo);
    try {
      await _phone.release().timeout(patience);
    } catch (e) {
      debugPrint('release: $e'); // Android may have taken it apart already: it is over all the same
    }
  }
}

/// Looked at once a second: true when no picture went out for a while, though the last one is sent again every second.
class StillWatch {
  int? _sent;
  int _still = 0, _next = 3;

  bool look(int sent) {
    if (sent != _sent) {
      _sent = sent;
      _still = 0;
      _next = 3;
      return false;
    }
    if (++_still != _next) return false;
    _next *= 2;
    return true;
  }
}

/// As the person who runs it wants it. The server allows no more than this either (server/quality.js STEPS).
abstract final class ScreenQuality {
  static const longest = 1280, fps = 30, bitrate = 1500000;

  /// The phone's encoder takes even sides only, and for H.264 there is no other encoder to fall back on.
  static (int, int) size(int width, int height) {
    final by = max(1.0, max(width, height) / longest);
    int even(int side) => (side / by / 2 + 1e-9).floor() * 2;
    return (even(width), even(height));
  }
}

/// For the server's log: what really goes out, from one look to the next.
class SendingLog {
  int? _bytes;
  num _at = 0;

  String? look(Map<Object?, Object?> out, String codec, num seconds) {
    final bytes = (out['bytesSent'] as num?)?.toInt() ?? 0, before = _bytes, passed = seconds - _at;
    _bytes = bytes;
    _at = seconds;
    if (before == null || passed <= 0) return null;
    return '${codec.split('/').last} ${out['encoderImplementation'] ?? 'unknown'} ${out['frameWidth']}x${out['frameHeight']} '
        '${(out['framesPerSecond'] as num?)?.round() ?? 0}fps ${((bytes - before) * 8 / passed / 1000).round()}kbps limit ${out['qualityLimitationReason']}';
  }
}

/// What is captured goes to Janus the same way from either kind of phone.
abstract class CapturedScreen implements PhoneScreen {
  CapturedScreen({required this.note, required this.sends});

  /// For the server's log too, but nothing is wrong.
  final void Function(String detail) sends;

  /// For the server's log: what this phone did with the screen.
  final void Function(String detail) note;

  MediaStream? _stream;
  RTCPeerConnection? _pc;
  Timer? _patience;
  Timer? _looking;

  /// What the phone says about the capturing, when no picture comes.
  Future<String?> state();

  @override
  Future<String> connect({required void Function() onUp, required void Function() onLost}) async {
    await _close();
    final stream = _stream!;
    final pc = _pc = await createPeerConnection({
      'sdpSemantics': 'unified-plan',
      // straight to Janus from any line, as the page's own (web/lib.js RTC)
      'iceServers': [
        {'urls': 'stun:stun.l.google.com:19302'},
      ],
    });
    final gathered = Completer<void>();
    pc.onIceGatheringState = (s) {
      if (s == RTCIceGatheringState.RTCIceGatheringStateComplete && !gathered.isCompleted) gathered.complete();
    };
    var done = false;
    void lost() {
      if (done || _pc != pc) return;
      done = true;
      _patience?.cancel();
      onLost();
    }

    pc.onConnectionState = (s) {
      if (_pc != pc) return;
      if (s == RTCPeerConnectionState.RTCPeerConnectionStateConnected) {
        _patience?.cancel();
        _lookAfter(pc);
        onUp();
      }
      if (s == RTCPeerConnectionState.RTCPeerConnectionStateFailed) lost();
    };
    final transceiver = await pc.addTransceiver(
      track: stream.getVideoTracks().first,
      init: RTCRtpTransceiverInit(direction: TransceiverDirection.SendOnly, streams: [stream]),
    );
    await pc.setLocalDescription(await pc.createOffer());
    final sender = transceiver.sender;
    final parameters = sender.parameters..degradationPreference = RTCDegradationPreference.MAINTAIN_FRAMERATE; // rather less sharp for a moment than jerky
    for (final e in parameters.encodings ?? <RTCRtpEncoding>[]) {
      e
        ..maxBitrate = ScreenQuality.bitrate
        ..maxFramerate = ScreenQuality.fps;
    }
    await sender.setParameters(parameters);
    await gathered.future.timeout(const Duration(milliseconds: 1500), onTimeout: () {});
    _patience = Timer(const Duration(seconds: 15), lost);
    return (await pc.getLocalDescription())!.sdp!;
  }

  @override
  Future<void> answer(String sdp) async => _pc?.setRemoteDescription(RTCSessionDescription(sdp, 'answer'));

  // For the server's log: what goes out, and what the phone says when nothing does
  void _lookAfter(RTCPeerConnection pc) {
    _looking?.cancel();
    final watch = StillWatch();
    final log = SendingLog(), since = Stopwatch()..start();
    var notes = 0, busy = false, looks = 0;
    _looking = Timer.periodic(const Duration(seconds: 1), (_) async {
      if (busy || _pc != pc) return;
      busy = true;
      try {
        int count(List<StatsReport> all, String type, String key) => all.where((s) => s.type == type && s.values['kind'] == 'video').fold(0, (n, s) => n + ((s.values[key] as num?)?.toInt() ?? 0));
        final all = await pc.getStats();
        if (looks++ % 10 == 0 && looks <= 300) {
          final out = all.where((s) => s.type == 'outbound-rtp' && s.values['kind'] == 'video').firstOrNull;
          final codec = all.where((s) => s.id == out?.values['codecId']).firstOrNull?.values['mimeType'];
          final said = out == null ? null : log.look(out.values, '${codec ?? 'unknown'}', since.elapsedMilliseconds / 1000);
          if (said != null && _pc == pc) sends(said);
        }
        final sent = count(all, 'outbound-rtp', 'framesSent');
        if (_pc != pc || !watch.look(sent)) return;
        final did = await state();
        if (++notes <= 3) note('no picture: sent $sent, taken ${count(all, 'media-source', 'frames')}, $did');
      } catch (e) {
        if (++notes <= 3) note('no picture, and $e');
      } finally {
        busy = false;
      }
    });
  }

  Future<void> _close() async {
    _patience?.cancel();
    _looking?.cancel();
    final pc = _pc;
    _pc = null;
    await pc?.close();
    await pc?.dispose();
  }

  Future<void> _letGo() async {
    await _close();
    final stream = _stream;
    _stream = null;
    for (final t in stream?.getTracks() ?? <MediaStreamTrack>[]) {
      await t.stop();
    }
    await stream?.dispose();
  }
}

class AndroidScreen extends CapturedScreen {
  AndroidScreen({required this.explainMarks, required super.note, required super.sends});

  /// Android's settings page says nothing of why: true when the person wants to go there.
  final Future<bool> Function() explainMarks;
  bool _asked = false;
  static const _android = MethodChannel('cobrowse/share');

  @override
  Future<bool> capture({required void Function() onEnded}) async {
    await askPhone([Permission.notification]); // for the button that ends it from anywhere; it works without
    // drawing over other apps is allowed only in the settings; sharing works without. Asked once per start of the app
    if (!_asked && !await Permission.systemAlertWindow.isGranted) {
      _asked = true;
      if (await explainMarks()) await questions.ask(Permission.systemAlertWindow.request);
    }
    // Whoever picks a single app has it in front of ours at once. From back there Android starts nothing that uses the microphone,
    // and stops ours with the call in it: so the call's notification has to be there before the question.
    try {
      await callOn().timeout(const Duration(seconds: 3));
    } catch (e) {
      debugPrint('call: $e'); // the whole screen can be shared without
    }
    // every time: Android takes one answer for one share
    if (!await Helper.requestCapturePermission()) return false;
    _android.setMethodCallHandler((call) async {
      if (call.method == 'ended') onEnded();
    });
    await _android.invokeMethod<void>('start');
    final stream = _stream = await navigator.mediaDevices.getDisplayMedia({'video': true, 'audio': false});
    await _android.invokeMethod<void>('watch', stream.getVideoTracks().first.id);
    // Captured in the size it is sent in. Made smaller only on its way out (scaleResolutionDownBy), a side can become odd.
    try {
      final from = (await _android.invokeListMethod<int>('size'))!;
      final (width, height) = ScreenQuality.size(from[0], from[1]);
      await _android.invokeMethod<void>('resize', [width, height]);
    } catch (e) {
      note('full size: $e'); // goes out all the same
    }
    return true;
  }

  @override
  Future<String?> state() => _android.invokeMethod<String>('state');

  @override
  Future<void> mark(Map<String, Object?> mark) => _android.invokeMethod<void>('mark', mark);

  @override
  Future<void> release() async {
    await _letGo();
    await _android.invokeMethod<void>('stop');
  }

  @override
  Future<void> callOn() => _android.invokeMethod<void>('call');

  @override
  Future<void> callOver() => _android.invokeMethod<void>('over');
}

/// iPhone: an extension of the app captures the whole screen (ios/ScreenBroadcast), started by the person on a sheet of iOS. It
/// hands the pictures to flutter_webrtc in here, which has to be waiting for them by then.
class IosScreen extends CapturedScreen {
  IosScreen({required super.note, required super.sends, this.patience = const Duration(seconds: 60), Future<MediaStream> Function()? listen})
    : _listen =
          listen ??
          (() => navigator.mediaDevices.getDisplayMedia({
            'video': {'deviceId': 'broadcast-manual'},
            'audio': false,
          }));
  static const _ios = MethodChannel('cobrowse/share');
  final Future<MediaStream> Function() _listen;

  /// iOS does not say when the sheet is put away again.
  final Duration patience;
  Completer<bool>? _sheet;

  @override
  Future<bool> capture({required void Function() onEnded}) async {
    final sheet = _sheet = Completer<bool>();
    _ios.setMethodCallHandler((call) async {
      if (call.method == 'began' && !sheet.isCompleted) sheet.complete(true);
      if (call.method == 'ended') sheet.isCompleted ? onEnded() : sheet.complete(false);
    });
    _stream = await _listen();
    if (await _ios.invokeMethod<bool>('ask') != true) throw StateError('no sheet for sharing the screen');
    return sheet.future.timeout(patience, onTimeout: () => false);
  }

  @override
  Future<void> release() async {
    final sheet = _sheet;
    if (sheet != null && !sheet.isCompleted) sheet.complete(false);
    await _letGo();
    await _ios.invokeMethod<void>('stop');
  }

  @override
  Future<String?> state() => _ios.invokeMethod<String>('state');

  /// No app may draw over another one there; the other side is told so (web_page.dart) and not offered to.
  @override
  Future<void> mark(Map<String, Object?> mark) async {}

  // the call goes on in another app by itself: UIBackgroundModes in Info.plist
  @override
  Future<void> callOn() async {}
  @override
  Future<void> callOver() async {}
}
