import 'package:flutter/services.dart';

/// The other half of web/app-sound.js, and the ringing while the list is in front (web/phone.js createRinger): see Sound.kt and Tones.swift.
class Sound {
  Sound(this._tell);
  final void Function(Map<String, Object?> message) _tell;
  static const _phone = MethodChannel('cobrowse/sound');

  Future<void> onMessage(Map<String, Object?> m) async {
    switch (m['type']) {
      case 'bell':
        await _phone.invokeMethod<void>('bell', m['on'] == true);
      case 'tone':
        await _phone.invokeMethod<void>('tone', {'kind': m['kind'], 'notes': m['notes'], 'every': m['every']});
      case 'sound-look':
        final now = await _phone.invokeMapMethod<String, Object?>('look');
        _tell({'type': 'sound', ...?now});
    }
  }

  /// Another page: nothing of the last one goes on.
  Future<void> pageLeft() => _phone.invokeMethod<void>('reset');
}
