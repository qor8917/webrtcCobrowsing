import 'package:cobrowse_app/sound.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final asked = <(String, Object?)>[], told = <Map<String, Object?>>[];
  final sound = Sound(told.add);

  setUp(() {
    asked.clear();
    told.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('cobrowse/sound'), (call) async {
      asked.add((call.method, call.arguments));
      return call.method == 'look' ? {'mode': 'call', 'uses': ['voice'], 'aec': true} : null;
    });
  });

  test('the page asks by which volume the other side is heard', () async {
    await sound.onMessage({'type': 'sound-look'});
    expect(told, [
      {'type': 'sound', 'mode': 'call', 'uses': ['voice'], 'aec': true},
    ]);
  });

  test('the page dials, and its call ends', () async {
    const notes = [
      [523, 0],
      [784, 200],
    ];
    await sound.onMessage({'type': 'tone', 'kind': 'dial', 'notes': notes, 'every': 3000});
    await sound.onMessage({'type': 'tone', 'kind': 'off'});
    expect(asked.map((a) => a.$1), ['tone', 'tone']);
    expect(asked.first.$2, {'kind': 'dial', 'notes': notes, 'every': 3000});
    expect(asked.last.$2, {'kind': 'off', 'notes': null, 'every': null});
  });

  test('the page rings and stops, and leaving it stops too', () async {
    await sound.onMessage({'type': 'bell', 'on': true});
    await sound.onMessage({'type': 'bell', 'on': false});
    await sound.pageLeft();
    expect(asked, [('bell', true), ('bell', false), ('reset', null)]);
    expect(told, isEmpty);
  });
}
