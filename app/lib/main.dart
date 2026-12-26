import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'setup_page.dart';
import 'web_page.dart';

const _key = 'home';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final store = await SharedPreferences.getInstance();
  runApp(CobrowseApp(store: store));
}

class CobrowseApp extends StatefulWidget {
  const CobrowseApp({super.key, required this.store});
  final SharedPreferences store;

  @override
  State<CobrowseApp> createState() => _CobrowseAppState();
}

class _CobrowseAppState extends State<CobrowseApp> {
  late Uri? _page = Uri.tryParse(widget.store.getString(_key) ?? 'none:')?.asHttps;

  @override
  Widget build(BuildContext context) => MaterialApp(
    title: '상담 전화',
    debugShowCheckedModeBanner: false,
    theme: ThemeData(colorSchemeSeed: const Color(0xFF2D6CDF)),
    home: switch (_page) {
      final page? => WebPage(
        start: page,
        onHome: (home) => widget.store.setString(_key, '$home'),
        onReset: () {
          widget.store.remove(_key);
          setState(() => _page = null);
        },
      ),
      null => SetupPage(onDone: (page) => setState(() => _page = page)),
    },
  );
}

extension on Uri {
  Uri? get asHttps => scheme == 'https' ? this : null;
}
