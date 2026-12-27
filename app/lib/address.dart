/// What the person pasted: a registration link (also with words around it), or just the server's address.
/// Null when it is neither. Only https: camera and microphone work nowhere else.
Uri? startPage(String typed, {required bool agent}) {
  final link = RegExp(r'https://\S+').firstMatch(typed)?.group(0) ?? typed.trim();
  if (link.isEmpty || link.contains(RegExp(r'\s'))) return null;
  final uri = Uri.tryParse(link.contains('://') ? link : 'https://$link');
  if (uri == null || uri.scheme != 'https' || uri.host.isEmpty || !(uri.host.contains('.') || uri.host.contains(':'))) return null;
  if (uri.path == '/phone.html' && uri.queryParameters.containsKey('code')) return uri;
  return Uri(scheme: 'https', host: uri.host, port: uri.port, path: '/phone.html', queryParameters: {'as': agent ? 'agent' : 'customer'});
}

/// The list page behind [page], to open next time; null for any other page. A registration code works only once.
Uri? homeOf(Uri page) {
  final as = page.queryParameters['as'];
  if (page.path != '/phone.html' || (as != 'agent' && as != 'customer')) return null;
  return page.replace(queryParameters: {'as': as!}, fragment: null);
}

/// Where an incoming call leads: answered already, or to its ringing in the list. Null when it is not from our server.
Uri? callPage(Uri home, Map<Object?, Object?> call) {
  final origin = Uri.tryParse('${call['origin']}'), as = call['as'], id = '${call['call']}';
  if (origin == null || !sameServer(origin, home) || (as != 'agent' && as != 'customer') || !RegExp(r'^[0-9a-f-]{36}$').hasMatch(id)) return null;
  final page = call['page'];
  if (page != null) return RegExp(r'^/(agent|customer)\.html\?room=[0-9a-f-]{36}&phone=1$').hasMatch('$page') ? home.resolve('$page') : null;
  return Uri(scheme: 'https', host: home.host, port: home.port, path: '/phone.html', queryParameters: {'as': '$as', if (call['accept'] == true) 'accept': id});
}

bool sameServer(Uri page, Uri home) => page.scheme == 'https' && page.host == home.host && page.port == home.port;

/// The page of a call, while it has microphone and camera.
bool isCall(String? page) => const {'/agent.html', '/customer.html'}.contains(Uri.tryParse(page ?? '')?.path);

/// What the page answered to the phone's back button (window.cobrowseBack): 'stay' when it took care of it. Else out of the app.
bool staysOnBack(Object answer) => '$answer'.contains('stay');
