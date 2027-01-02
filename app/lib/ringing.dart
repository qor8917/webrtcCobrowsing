import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';

import 'permissions.dart';
import 'settings_page.dart';

/// Ringing while the app is closed is the phone's part (Ringer.kt, Calls.swift); this only connects it with the page (web/phone.html).
class Ringing {
  Ringing(this._tell, {this.iPhone = false});
  final bool iPhone; // its own screen of a call needs no permission
  final void Function(Map<String, Object?> message) _tell;
  static const _phone = MethodChannel('cobrowse/ring');

  /// The call with which the app was started from its ringing, if it was. [onCall]: the same, for later ones.
  Future<Map<Object?, Object?>?> start(void Function(Map<Object?, Object?> call) onCall) {
    _phone.setMethodCallHandler((c) async {
      if (c.method == 'call') onCall(c.arguments as Map<Object?, Object?>);
    });
    return _phone.invokeMapMethod<Object?, Object?>('launch');
  }

  /// The list is open, on this side of our server. ask: 'once' as the page opens, 'button' when the person pressed for it.
  Future<void> hello(Map<String, Object?> m) async {
    final ask = m['ask'];
    var allowed = iPhone || await Permission.notification.isGranted;
    if (!allowed && ask != null) {
      final since = Stopwatch()..start();
      final answer = (await askPhone([Permission.notification]))[Permission.notification]!;
      allowed = await Permission.notification.isGranted; // before Android 13 there is no question, and it is on unless turned off
      if (ask == 'button' && needsSettings(refusedForGood: answer.refusedForGood, took: since.elapsed)) await openSettingsFor('alarm');
    } else if (ask == 'button' && !iPhone) {
      await _phone.invokeMethod<void>('full'); // over the lock screen: what Android does not ask itself
    }
    final device = await _phone.invokeMapMethod<String, Object?>('device', {'as': m['as'], 'origin': m['origin']});
    _tell({'type': 'ring-device', ...?device, 'allowed': allowed});
  }
}
