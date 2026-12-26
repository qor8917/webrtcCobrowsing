import 'permissions.dart';

/// What the phone allows us, for the settings page (web/phone.html): how it stands, and changing it.
/// Notifications and the lock screen are Ringing's.
class PhoneSettings<K> {
  PhoneSettings(this.kinds, {required this.look, required this.ask, required this.openSettings, required this.tell});
  final Map<String, K> kinds;
  final Future<bool> Function(K kind) look;
  final Future<({bool refusedForGood, Duration took})> Function(K kind) ask;
  final Future<void> Function(String what) openSettings;
  final void Function(Map<String, Object?> message) tell;

  Future<void> onMessage(Map<String, Object?> m) async {
    if (m['type'] == 'settings-change') {
      final kind = kinds[m['what']];
      if (kind == null) return;
      if (await look(kind)) {
        await openSettings(m['what']! as String); // no app can take a permission back by itself
      } else {
        final answer = await ask(kind);
        if (needsSettings(refusedForGood: answer.refusedForGood, took: answer.took)) await openSettings(m['what']! as String);
      }
    }
    tell({'type': 'settings', for (final MapEntry(:key, :value) in kinds.entries) key: await look(value)});
  }
}
