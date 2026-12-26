import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';

const _android = MethodChannel('cobrowse/permissions');

/// The phone's settings page with the very switch for [what] ('alarm', 'full', 'overlay'): the app's own page does not have
/// each of them. That page for everything else, and where a phone has no such page. [appPage]: for tests.
Future<void> openSettingsFor(String? what, {Future<Object?> Function() appPage = openAppSettings}) async {
  if (const ['alarm', 'full', 'overlay'].contains(what)) {
    try {
      if (await _android.invokeMethod<bool>('page', what) ?? false) return;
    } on PlatformException catch (_) {
      // the app's page then
    } on MissingPluginException catch (_) {}
  }
  await appPage();
}
