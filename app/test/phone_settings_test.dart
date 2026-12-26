import 'package:cobrowse_app/phone_settings.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late List<String> log;
  late List<Map<String, Object?>> told;
  late Set<String> allowed;
  PhoneSettings<String> make({bool forGood = false, Duration took = const Duration(seconds: 2), bool yes = true}) {
    log = [];
    told = [];
    return PhoneSettings<String>(
      {'camera': 'cam', 'overlay': 'over'},
      look: (k) async => allowed.contains(k),
      ask: (k) async {
        log.add('ask $k');
        if (yes) allowed.add(k);
        return (refusedForGood: forGood, took: took);
      },
      openSettings: (what) async => log.add('settings $what'),
      tell: told.add,
    );
  }

  setUp(() => allowed = {'over'});

  test('says how each stands', () async {
    await make().onMessage({'type': 'settings-look'});
    expect(told, [
      {'type': 'settings', 'camera': false, 'overlay': true},
    ]);
  });
  test('off: the phone asks, and the page hears how it went', () async {
    await make().onMessage({'type': 'settings-change', 'what': 'camera'});
    expect(log, ['ask cam']);
    expect(told.last, {'type': 'settings', 'camera': true, 'overlay': true});
  });
  test('on: only the phone\'s settings turn it off', () async {
    await make().onMessage({'type': 'settings-change', 'what': 'overlay'});
    expect(log, ['settings overlay']);
  });
  test('refused for good, no question comes up: the settings', () async {
    await make(forGood: true, took: const Duration(milliseconds: 50), yes: false).onMessage({'type': 'settings-change', 'what': 'camera'});
    expect(log, ['ask cam', 'settings camera']);
  });
  test('something this app does not know changes nothing', () async {
    await make().onMessage({'type': 'settings-change', 'what': 'other'});
    expect(log, isEmpty);
  });
}
