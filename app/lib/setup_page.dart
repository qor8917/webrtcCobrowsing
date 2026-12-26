import 'package:material_ui/material_ui.dart';

import 'address.dart';

/// The first start: which server, and which side.
class SetupPage extends StatefulWidget {
  const SetupPage({super.key, required this.onDone});
  final void Function(Uri page) onDone;

  @override
  State<SetupPage> createState() => _SetupPageState();
}

class _SetupPageState extends State<SetupPage> {
  final _text = TextEditingController();
  bool _agent = false;
  String? _wrong;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _start() {
    final page = startPage(_text.text, agent: _agent);
    if (page != null) return widget.onDone(page);
    setState(() => _wrong = '링크나 주소를 다시 확인해 주세요');
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('상담 전화', style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 8),
              const Text('고객은 상담사가 보낸 등록 링크를, 상담사는 서버 주소를 붙여넣어 주세요.'),
              const SizedBox(height: 24),
              SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: false, label: Text('고객')),
                  ButtonSegment(value: true, label: Text('상담사')),
                ],
                selected: {_agent},
                onSelectionChanged: (s) => setState(() => _agent = s.first),
              ),
              const SizedBox(height: 16),
              TextField(
                controller: _text,
                keyboardType: TextInputType.url,
                autocorrect: false,
                minLines: 1,
                maxLines: 3,
                decoration: InputDecoration(border: const OutlineInputBorder(), labelText: '등록 링크 또는 서버 주소', errorText: _wrong),
              ),
              const SizedBox(height: 16),
              FilledButton(onPressed: _start, child: const Text('시작하기')),
            ],
          ),
        ),
      ),
    ),
  );
}
