import 'dart:async';

import 'package:cobrowse_app/permissions.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:permission_handler/permission_handler.dart';

void main() {
  test('only one question at a time: the phone fails a second one asked meanwhile', () async {
    final queue = Questions();
    final first = Completer<bool>();
    final log = <String>[];
    final a = queue.ask(() {
      log.add('notifications');
      return first.future;
    });
    final b = queue.ask(() async {
      log.add('camera');
      return true;
    });
    await pumpEventQueue();
    expect(log, ['notifications']);
    first.complete(false);
    expect([await a, await b], [false, true]);
    expect(log, ['notifications', 'camera']);
  });
  test('a question that fails does not hold up the next', () async {
    final queue = Questions();
    await expectLater(queue.ask<bool>(() async => throw StateError('already running')), throwsStateError);
    expect(await queue.ask(() async => true), true);
  });

  (MediaAnswers<String>, List<String>) make(Set<String> allowed, {required DateTime Function() now}) {
    final log = <String>[];
    return (
      MediaAnswers<String>(
        ask: (kinds) async {
          log.add('ask ${kinds.join('+')}');
          return {for (final k in kinds) k: allowed.contains(k)};
        },
        look: (kind) async {
          log.add('look $kind');
          return allowed.contains(kind);
        },
        now: now,
      ),
      log,
    );
  }

  test('microphone yes, camera no: the page then gets the microphone alone, without another question', () async {
    final at = DateTime(2026);
    final (media, log) = make({'mic'}, now: () => at);
    expect(await media.allow(['camera', 'mic']), false);
    expect(await media.allow(['camera']), false);
    expect(await media.allow(['mic']), true);
    expect(log, ['ask camera+mic', 'look camera', 'look mic']);
  });
  test('pressed for it later: the phone asks again', () async {
    var at = DateTime(2026);
    final (media, log) = make({'mic'}, now: () => at);
    await media.allow(['camera', 'mic']);
    at = at.add(const Duration(seconds: 5));
    await media.allow(['camera']);
    expect(log.last, 'ask camera');
  });

  test('the settings only when no question came up at all', () {
    expect(needsSettings(refusedForGood: true, took: const Duration(milliseconds: 80)), true);
    expect(needsSettings(refusedForGood: true, took: const Duration(seconds: 2)), false, reason: 'just said no');
    expect(needsSettings(refusedForGood: false, took: const Duration(milliseconds: 80)), false);
  });

  test('what Android says of each permission; an approximate place is a place', () async {
    TestWidgetsFlutterBinding.ensureInitialized();
    Object? asked;
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('cobrowse/permissions'), (call) async {
      asked = call.arguments;
      return {
        'android.permission.CAMERA': {'granted': false, 'again': true},
        'android.permission.RECORD_AUDIO': {'granted': false, 'again': false},
        'android.permission.ACCESS_FINE_LOCATION': {'granted': false, 'again': false},
        'android.permission.ACCESS_COARSE_LOCATION': {'granted': true, 'again': false},
      };
    });
    final got = await askPhone([Permission.camera, Permission.microphone, Permission.locationWhenInUse], android: true);
    expect((asked! as List).length, 4);
    expect(got[Permission.camera], (granted: false, refusedForGood: false));
    expect(got[Permission.microphone], (granted: false, refusedForGood: true));
    expect(got[Permission.locationWhenInUse], (granted: true, refusedForGood: false));
  });
}
