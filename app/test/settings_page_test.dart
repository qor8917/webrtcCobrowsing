import 'package:cobrowse_app/settings_page.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  Future<List<String>> opened(String? what, {bool? there}) async {
    final log = <String>[];
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('cobrowse/permissions'), (call) async {
      log.add('${call.method} ${call.arguments}');
      if (there == null) throw PlatformException(code: 'x');
      return there;
    });
    await openSettingsFor(what, appPage: () async => log.add('app'));
    return log;
  }

  test('a switch with a page of its own: that page', () async {
    for (final what in ['alarm', 'full', 'overlay']) {
      expect(await opened(what, there: true), ['page $what']);
    }
  });
  test('a phone without that page: the app\'s', () async {
    expect(await opened('full', there: false), ['page full', 'app']);
    expect(await opened('full'), ['page full', 'app']);
  });
  test('camera, or nothing named: the app\'s, where they are', () async {
    expect(await opened('camera', there: true), ['app']);
    expect(await opened(null, there: true), ['app']);
  });
}
