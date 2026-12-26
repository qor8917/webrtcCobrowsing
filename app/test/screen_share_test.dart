import 'package:cobrowse_app/screen_share.dart';
import 'package:flutter_test/flutter_test.dart';

class FakePhone implements PhoneScreen {
  FakePhone({this.allow = true});
  bool allow;
  final log = <String>[];
  void Function()? ended, up, lost;
  @override
  Future<bool> capture({required void Function() onEnded}) async {
    log.add('capture');
    ended = onEnded;
    return allow;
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
  Future<void> release() async => log.add('release');
}

void main() {
  (ScreenShare, FakePhone, List<Map<String, Object?>>) make({bool allow = true}) {
    final told = <Map<String, Object?>>[], phone = FakePhone(allow: allow);
    return (ScreenShare(phone, told.add, retryDelay: Duration.zero), phone, told);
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
    expect(phone.log.last, 'release');
    await share.pageLeft();
    expect(phone.log.where((l) => l == 'release').length, 1);
  });
  test('marks are drawn only while the screen is shared', () async {
    final (share, phone, _) = make();
    await share.onMessage({'type': 'mark', 'id': 1});
    expect(phone.log, isEmpty);
    await share.onMessage({'type': 'screen-start'});
    await share.onMessage({'type': 'mark', 'id': 2});
    expect(phone.log.last, 'mark 2');
  });
}
