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

class AndroidScreen implements PhoneScreen {
  AndroidScreen({required this.explainMarks});

  /// Android's settings page says nothing of why: true when the person wants to go there.
  final Future<bool> Function() explainMarks;
  bool _asked = false;
  static const _android = MethodChannel('cobrowse/share');
  MediaStream? _stream;
  RTCPeerConnection? _pc;
  Timer? _patience;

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
    return true;
  }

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
    final parameters = sender.parameters..degradationPreference = RTCDegradationPreference.MAINTAIN_RESOLUTION; // rather fewer pictures than blurred ones
    // small writing has to stay readable, and a phone's full size is more than the line needs to carry
    final screen = PlatformDispatcher.instance.displays.first.size;
    for (final e in parameters.encodings ?? <RTCRtpEncoding>[]) {
      e
        ..maxBitrate = 2500000
        ..maxFramerate = 15
        ..scaleResolutionDownBy = max(1.0, screen.longestSide / 1600);
    }
    await sender.setParameters(parameters);
    await gathered.future.timeout(const Duration(milliseconds: 1500), onTimeout: () {});
    _patience = Timer(const Duration(seconds: 15), lost);
    return (await pc.getLocalDescription())!.sdp!;
  }

  @override
  Future<void> answer(String sdp) async => _pc?.setRemoteDescription(RTCSessionDescription(sdp, 'answer'));

  @override
  Future<void> mark(Map<String, Object?> mark) => _android.invokeMethod<void>('mark', mark);

  Future<void> _close() async {
    _patience?.cancel();
    final pc = _pc;
    _pc = null;
    await pc?.close();
    await pc?.dispose();
  }

  @override
  Future<void> release() async {
    await _close();
    final stream = _stream;
    _stream = null;
    for (final t in stream?.getTracks() ?? <MediaStreamTrack>[]) {
      await t.stop();
    }
    await stream?.dispose();
    await _android.invokeMethod<void>('stop');
  }

  @override
  Future<void> callOn() => _android.invokeMethod<void>('call');

  @override
  Future<void> callOver() => _android.invokeMethod<void>('over');
}

/// iPhone: its whole screen can only be captured by an extension of the app, which is not made yet.
class IosScreen implements PhoneScreen {
  @override
  Future<bool> capture({required void Function() onEnded}) => throw UnsupportedError('broadcast extension');
  @override
  Future<String> connect({required void Function() onUp, required void Function() onLost}) => throw UnsupportedError('broadcast extension');
  @override
  Future<void> answer(String sdp) async {}
  @override
  Future<void> mark(Map<String, Object?> mark) async {}
  @override
  Future<void> release() async {}
  @override
  Future<void> callOn() async {}
  @override
  Future<void> callOver() async {}
}
