import 'package:cobrowse_app/address.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a registration link opens as it is, whoever was chosen', () {
    final link = 'https://pc.example.net:8443/phone.html?code=0123456789abcdef0123456789abcdef';
    expect(startPage(' $link\n', agent: true).toString(), link);
    // as people send it: with words around it
    expect(startPage('상담 전화 등록\n$link', agent: false).toString(), link);
  });
  test('a plain address opens the calling page of that side', () {
    expect(startPage('pc.example.net:8443', agent: true).toString(), 'https://pc.example.net:8443/phone.html?as=agent');
    expect(startPage('https://pc.example.net:8443/', agent: false).toString(), 'https://pc.example.net:8443/phone.html?as=customer');
  });
  test('anything else is refused', () {
    for (final s in ['', 'hello there', 'http://pc.example.net:8443/', 'javascript:alert(1)', 'https://']) {
      expect(startPage(s, agent: true), isNull, reason: s);
    }
  });
  test('home: where the app opens the next time, without the used code', () {
    expect(homeOf(Uri.parse('https://a.b:8443/phone.html?as=customer&new')).toString(), 'https://a.b:8443/phone.html?as=customer');
    expect(homeOf(Uri.parse('https://a.b:8443/phone.html?as=agent&over=me')).toString(), 'https://a.b:8443/phone.html?as=agent');
    expect(homeOf(Uri.parse('https://a.b:8443/phone.html?code=ab')), isNull);
    expect(homeOf(Uri.parse('https://a.b:8443/customer.html?room=x')), isNull);
  });
  test('only our own server is shown inside the app, where camera and microphone are open', () {
    final home = Uri.parse('https://a.b:8443/phone.html?as=agent');
    expect(sameServer(Uri.parse('https://a.b:8443/agent.html?room=x'), home), isTrue);
    for (final s in ['https://a.b/agent.html', 'http://a.b:8443/', 'https://a.b.evil.com:8443/', 'intent://a.b:8443/#Intent;end', 'about:blank']) {
      expect(sameServer(Uri.parse(s), home), isFalse, reason: s);
    }
  });
}
