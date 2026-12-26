import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';

/// Ringing while the app is closed is Android's part (Ringer.kt); this only connects it with the page (web/phone.html).
class Ringing {
  Ringing(this._tell);
  final void Function(Map<String, Object?> message) _tell;
  static const _android = MethodChannel('cobrowse/ring');

  /// The call with which the app was started from its ringing, if it was. [onCall]: the same, for later ones.
  Future<Map<Object?, Object?>?> start(void Function(Map<Object?, Object?> call) onCall) {
    _android.setMethodCallHandler((c) async {
      if (c.method == 'call') onCall(c.arguments as Map<Object?, Object?>);
    });
    return _android.invokeMapMethod<Object?, Object?>('launch');
  }

  /// The list is open, on this side of our server. ask: 'once' as the page opens, 'button' when the person pressed for it.
  Future<void> hello(Map<String, Object?> m) async {
    final ask = m['ask'];
    var allowed = await Permission.notification.isGranted;
    if (!allowed && ask != null) allowed = (await Permission.notification.request()).isGranted;
    if (ask == 'button') allowed ? await _android.invokeMethod<void>('full') : await openAppSettings(); // what Android does not ask itself
    final device = await _android.invokeMapMethod<String, Object?>('device', {'as': m['as'], 'origin': m['origin']});
    _tell({'type': 'ring-device', ...?device, 'allowed': allowed});
  }
}
