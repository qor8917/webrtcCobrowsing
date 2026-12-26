import 'package:cobrowse_app/setup_page.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

void main() {
  testWidgets('asks for the link once, and says what is wrong with a bad one', (tester) async {
    Uri? got;
    await tester.pumpWidget(MaterialApp(home: SetupPage(onDone: (u) => got = u)));
    await tester.enterText(find.byType(TextField), 'nothing');
    await tester.tap(find.text('시작하기'));
    await tester.pump();
    expect(got, isNull);
    expect(find.textContaining('다시 확인해 주세요'), findsOneWidget);
    await tester.tap(find.text('상담사'));
    await tester.enterText(find.byType(TextField), 'a.b:8443');
    await tester.tap(find.text('시작하기'));
    expect(got.toString(), 'https://a.b:8443/phone.html?as=agent');
  });
}
