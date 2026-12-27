import 'dart:async';

import 'package:cobrowse_app/screen_share.dart';
import 'package:flutter_test/flutter_test.dart';

class FakePhone implements PhoneScreen {
  FakePhone({this.allow = true});
  bool allow;
  Completer<bool>? answer_;
  final log = <String>[];
  Future<void> Function()? releasing;
  void Function()? ended, up, lost;
  @override
  Future<bool> capture({required void Function() onEnded}) async {
    log.add('capture');
    ended = onEnded;
    return answer_?.future ?? allow;
  }

  @override
  Future<String> connect({required void Function() onUp, required void Function() onLost}) async {
    log.add('connect');
    up = onUp;
    lost = onLost;
    return 'offer${log.where((l) => l == 'connect').length}';
  }

  @override
  Future<void> answer(String sdp) async => log.add('answer $sdp');
  @override
  Future<void> mark(Map<String, Object?> m) async => log.add('mark ${m['id']}');
  @override
  Future<void> release() async {
    log.add('release');
    await releasing?.call();
  }

  @override
  Future<void> callOver() async => log.add('over');
  @override
  Future<void> callOn() async => log.add('on');
}

void main() {
  (ScreenShare, FakePhone, List<Map<String, Object?>>) make({bool allow = true}) {
    final told = <Map<String, Object?>>[], phone = FakePhone(allow: allow);
    return (ScreenShare(phone, told.add, retryDelay: Duration.zero, patience: const Duration(milliseconds: 20), letGo: Duration.zero), phone, told);
  }

  test('captures, connects, and says so once the other end is there', () async {
    final (share, phone, told) = make();
    await share.onMessage({'type': 'screen-start'});
    expect(told, [
      {'type': 'offer', 'sdp': 'offer1'},
    ]);
    await share.onMessage({'type': 'screen-answer', 'sdp': 'a'});
    phone.up!();
    expect(told.last, {'type': 'on'});
    await share.onMessage({'type': 'screen-stop'});
    expect(told.last, {'type': 'off'});
    expect(phone.log, ['capture', 'connect', 'answer a', 'release']);
  });
  test('refused by the person', () async {
    final (share, phone, told) = make(allow: false);
    await share.onMessage({'type': 'screen-start'});
    expect(told, [
      {'type': 'off', 'why': 'denied'},
    ]);
    expect(phone.log, ['capture', 'release']);
  });
  test('the phone does not let it: the page hears that, and why, for the log', () async {
    final (share, phone, told) = make();
    phone.answer_ = Completer()..completeError('SecurityException');
    await share.onMessage({'type': 'screen-start'});
    expect(told, [
      {'type': 'trouble', 'detail': 'SecurityException'},
      {'type': 'off', 'why': 'failed'},
    ]);
    expect(phone.log.last, 'release');
  });
  test('ended from the status bar: the page is told; a second start asks anew', () async {
    final (share, phone, told) = make();
    await share.onMessage({'type': 'screen-start'});
    phone.ended!();
    await pumpEventQueue();
    expect(told.last, {'type': 'off'});
    await share.onMessage({'type': 'screen-start'});
    expect(phone.log, ['capture', 'connect', 'release', 'capture', 'connect']);
  });
  test('the network changed, or the server forgot us: a new connection, the same capture', () async {
    final (share, phone, told) = make();
    await share.onMessage({'type': 'screen-start'});
    phone.lost!();
    await pumpEventQueue();
    expect(told.last, {'type': 'offer', 'sdp': 'offer2'});
    await share.onMessage({'type': 'screen-again'});
    expect(told.last, {'type': 'offer', 'sdp': 'offer3'});
    expect(phone.log.where((l) => l == 'capture').length, 1);
  });
  test('the page is gone: nothing is captured any longer', () async {
    final (share, phone, _) = make();
    await share.onMessage({'type': 'screen-start'});
    await share.pageLeft();
    expect(phone.log.sublist(phone.log.length - 2), ['release', 'over']);
    await share.pageLeft();
    expect(phone.log.where((l) => l == 'release').length, 1);
  });
  test('a call goes on in another app without any sharing: from its microphone on, until its page is gone', () async {
    final (share, phone, _) = make();
    await share.callOn();
    await share.pageLeft();
    expect(phone.log, ['on', 'over']);
  });
  test('ended while in another app: the call goes on, until its page is gone', () async {
    final (share, phone, _) = make();
    await share.onMessage({'type': 'screen-start'});
    phone.ended!();
    await pumpEventQueue();
    expect(phone.log.last, 'release');
    await share.pageLeft();
    expect(phone.log.last, 'over');
  });
  test('the page hears of the end first: the other side has the face back before the picture is gone', () async {
    final (share, phone, told) = make();
    await share.onMessage({'type': 'screen-start'});
    Map<String, Object?>? before;
    phone.releasing = () async => before = told.last;
    await share.onMessage({'type': 'screen-stop'});
    expect(before, {'type': 'off'});
  });
  test('marks are drawn only while the screen is shared', () async {
    final (share, phone, _) = make();
    await share.onMessage({'type': 'mark', 'id': 1});
    expect(phone.log, isEmpty);
    await share.onMessage({'type': 'screen-start'});
    await share.onMessage({'type': 'mark', 'id': 2});
    expect(phone.log.last, 'mark 2');
  });
  test('taken back while the phone asks, and started again: the late yes to the first ends nothing of the second', () async {
    final (share, phone, told) = make();
    final late = phone.answer_ = Completer<bool>();
    final first = share.onMessage({'type': 'screen-start'});
    await pumpEventQueue();
    await share.onMessage({'type': 'screen-stop'});
    expect(told, [
      {'type': 'off'},
    ]);
    phone.answer_ = null;
    final second = share.onMessage({'type': 'screen-start'});
    await pumpEventQueue();
    expect(phone.log.where((l) => l == 'capture').length, 1, reason: 'the first question is still open');
    late.complete(true);
    await first;
    await second;
    expect(phone.log.sublist(phone.log.length - 3), ['release', 'capture', 'connect']);
    expect(told.last['type'], 'offer');
  });
  test('ended by Android, and letting go of it fails or hangs: the page is told all the same', () async {
    for (final releasing in <Future<void> Function()>[() => throw StateError('gone'), () => Completer<void>().future]) {
      final (share, phone, told) = make();
      phone.releasing = releasing;
      await share.onMessage({'type': 'screen-start'});
      phone.ended!();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(told.last, {'type': 'off'});
    }
  });

  group('a shared screen of which no picture goes out', () {
    List<bool> looks(StillWatch w, int n, {int sent = 0}) => List.generate(n, (_) => w.look(sent));
    test('is told of after three seconds, and then less and less often', () {
      final w = StillWatch();
      final drawn = looks(w, 40);
      expect([for (final (i, d) in drawn.indexed) if (d) i], [3, 6, 12, 24]);
    });
    test('is left alone while pictures go out, one a second is enough', () {
      final w = StillWatch();
      for (var i = 0; i < 40; i++) {
        expect(w.look(i ~/ 2), isFalse);
      }
      expect(looks(w, 4, sent: 20), [false, false, false, true], reason: 'counted from the last picture on');
    });
  });

  group('how a screen is sent', () {
    test('1280 along its longer side, both sides even: the phone\'s encoder refuses odd ones', () {
      expect(ScreenQuality.size(1080, 2340), (590, 1280));
      expect(ScreenQuality.size(2340, 1080), (1280, 590));
      for (var short = 700; short < 2200; short++) {
        for (final long in [2208, 2316, 2340, 2341, 2400, 3088, 3120]) {
          final (w, h) = ScreenQuality.size(short, long);
          expect(w.isEven && h.isEven && w <= 1280 && h <= 1280, isTrue, reason: '$short x $long: $w x $h');
          expect((w / h - short / long).abs(), lessThan(.003), reason: '$short x $long: $w x $h');
        }
      }
    });
    test('a small screen is not made larger', () => expect(ScreenQuality.size(721, 1200), (720, 1200)));
    test('30 pictures a second in at most 1.5 Mbps', () {
      expect((ScreenQuality.fps, ScreenQuality.bitrate), (30, 1500000));
    });
    test('is told with its format, encoder, size and rate since the last look', () {
      final log = SendingLog();
      Map<String, Object?> out(int bytes) => {'bytesSent': bytes, 'frameWidth': 576, 'frameHeight': 1280, 'framesPerSecond': 29.0, 'encoderImplementation': 'c2.qti.avc.encoder', 'qualityLimitationReason': 'none'};
      expect(log.look(out(1000), 'video/H264', 0), isNull, reason: 'nothing to compare with yet');
      expect(log.look(out(1000 + 750000), 'video/H264', 4), 'H264 c2.qti.avc.encoder 576x1280 29fps 1500kbps limit none');
    });
  });
}
