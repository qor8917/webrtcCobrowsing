import 'package:cobrowse_app/screen_share.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';

class FakeStream implements MediaStream {
  bool gone = false;
  @override
  List<MediaStreamTrack> getTracks() => [];
  @override
  Future<void> dispose() async => gone = true;
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('cobrowse/share');
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  final log = <String>[];
  late FakeStream stream;
  late IosScreen phone;
  var sheet = true;
  Future<void> says(String what) => messenger.handlePlatformMessage('cobrowse/share', const StandardMethodCodec().encodeMethodCall(MethodCall(what)), (_) {});
  Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 5));

  setUp(() {
    log.clear();
    sheet = true;
    stream = FakeStream();
    phone = IosScreen(
      note: (_) {},
      sends: (_) {},
      patience: const Duration(milliseconds: 60),
      listen: () async {
        log.add('listen');
        return stream;
      },
    );
    messenger.setMockMethodCallHandler(channel, (call) async {
      log.add(call.method);
      return call.method == 'ask' ? sheet : null;
    });
  });

  test('waits for the pictures before the person is asked, and shares once the iPhone records', () async {
    final allowed = phone.capture(onEnded: () => log.add('over'));
    await settle();
    expect(log, ['listen', 'ask']);
    await says('began');
    expect(await allowed, isTrue);
    await says('ended');
    expect(log.last, 'over', reason: 'ended at the top of the screen');
  });

  test('the sheet was put away, of which an iPhone says nothing: not for ever', () async {
    expect(await phone.capture(onEnded: () {}), isFalse);
    await phone.release();
    expect(stream.gone, isTrue);
    expect(log.last, 'stop');
  });

  test('taken back while the sheet is open', () async {
    final slow = IosScreen(note: (_) {}, sends: (_) {}, listen: () async => stream);
    final allowed = slow.capture(onEnded: () {});
    await settle();
    await slow.release();
    expect(await allowed, isFalse);
  });

  test('no such sheet on this phone', () async {
    sheet = false;
    await expectLater(phone.capture(onEnded: () {}), throwsA(isA<StateError>()));
  });
}
