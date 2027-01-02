import 'package:cobrowse_app/ringing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('an iPhone rings for calls without being asked about notifications', () async {
    final asked = <String>[], told = <Map<String, Object?>>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('cobrowse/ring'), (call) async {
      asked.add(call.method);
      return {'token': 'ab', 'key': 'k', 'full': true, 'ios': 'sandbox'};
    });
    // the notifications' plugin is not there in a test: asking it would throw
    await Ringing(told.add, iPhone: true).hello({'as': 'customer', 'origin': 'https://x.y', 'ask': 'button'});
    expect(asked, ['device']);
    expect(told, [
      {'type': 'ring-device', 'token': 'ab', 'key': 'k', 'full': true, 'ios': 'sandbox', 'allowed': true},
    ]);
  });
}
