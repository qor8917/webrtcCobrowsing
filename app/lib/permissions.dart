import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';

/// The phone's questions one after another: a second one asked while the first is open fails, and whoever asked would
/// wait for ever (a call answered while the phone still asks about notifications).
class Questions {
  Future<void> _last = Future.value();

  Future<T> ask<T>(Future<T> Function() question) {
    final answer = _last.then((_) => question());
    _last = answer.then((_) {}, onError: (_) {});
    return answer;
  }
}

final questions = Questions();

/// Camera and microphone for the page. A web view can only allow all that the page asked for, or nothing. With one of two
/// refused the page asks for each alone right after (web/call.js open): that is answered from what the person just said.
class MediaAnswers<K> {
  MediaAnswers({required this.ask, required this.look, this.now = DateTime.now});
  final Future<Map<K, bool>> Function(List<K> kinds) ask;
  final Future<bool> Function(K kind) look;
  final DateTime Function() now;
  static const _rightAfter = Duration(seconds: 2);
  DateTime? _refused;

  Future<bool> allow(List<K> kinds) async {
    final refused = _refused;
    if (kinds.length == 1 && refused != null && now().difference(refused) < _rightAfter) return look(kinds.single);
    final all = (await ask(kinds)).values.every((yes) => yes);
    _refused = all || kinds.length == 1 ? null : now();
    return all;
  }
}

/// After two refusals Android answers no by itself, at once and without a question: then only its settings help.
/// Someone who has just said no is not sent there.
bool needsSettings({required bool refusedForGood, required Duration took}) => refusedForGood && took < const Duration(milliseconds: 500);

typedef Answer = ({bool granted, bool refusedForGood});

final _names = {
  Permission.camera: ['CAMERA'],
  Permission.microphone: ['RECORD_AUDIO'],
  Permission.notification: ['POST_NOTIFICATIONS'],
  Permission.locationWhenInUse: ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION'],
};

/// The phone's question for all of [kinds] at once. On Android our own (Asker.kt), which always answers.
Future<Map<Permission, Answer>> askPhone(List<Permission> kinds, {bool? android}) => questions.ask(() async {
  if (!(android ?? Platform.isAndroid)) {
    return (await kinds.request()).map((k, s) => MapEntry(k, (granted: s.isGranted, refusedForGood: s.isPermanentlyDenied)));
  }
  final names = [
    for (final k in kinds)
      for (final n in _names[k]!) 'android.permission.$n',
  ];
  final got = (await const MethodChannel('cobrowse/permissions').invokeMapMethod<String, Map<Object?, Object?>>('ask', names))!;
  bool any(Permission k, String what) => _names[k]!.any((n) => got['android.permission.$n']?[what] == true);
  return {for (final k in kinds) k: (granted: any(k, 'granted'), refusedForGood: !any(k, 'granted') && !any(k, 'again'))};
});
