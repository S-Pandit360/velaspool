import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:velaspool_mobile/data/repositories/velaspool_repository.dart';
import 'package:velaspool_mobile/domain/models/auth_session.dart';
import 'package:velaspool_mobile/domain/models/print_job.dart';
import 'package:velaspool_mobile/domain/models/remote_printer.dart';
import 'package:velaspool_mobile/main.dart';
import 'package:velaspool_mobile/ui/view_models/velaspool_view_model.dart';
import 'package:velaspool_mobile/ui/views/home_screen.dart';

void main() {
  test('AuthSession decodes base64url payload cleanly', () {
    final map = {
      'uid': 'u123',
      'email': 'test@gmail.com',
      'displayName': 'Test User',
      'photoURL': '',
      'idToken': 'tok',
      'refreshToken': 'ref',
      'expiresAt': 9999999999999,
    };
    final encoded = base64Url.encode(utf8.encode(jsonEncode(map))).replaceAll('=', '');
    final session = AuthSession.fromBase64Url(encoded);
    expect(session.uid, 'u123');
    expect(session.email, 'test@gmail.com');
    expect(session.isExpiringSoon, isFalse);
  });

  test('RemoteDevice parses printers and enforces capability constraints', () {
    final device = RemoteDevice.fromJson({
      'deviceId': 'pc-1',
      'deviceName': 'Office PC',
      'platform': 'win32',
      'hostModeEnabled': true,
      'tunnelUrl': 'https://example.trycloudflare.com',
      'lanUrlsJson': '["http://192.168.1.50:3090"]',
      'printersJson': jsonEncode([
        {
          'name': 'Brother DCP-B7500D series',
          'company': 'Brother',
          'model': 'DCP-B7500D series',
          'connectionType': 'usb',
          'connectionLabel': 'USB',
          'supportsColor': false,
          'supportsDuplex': true,
          'online': true,
          'status': 'Normal',
          'isDefault': true,
        },
      ]),
      'updatedAt': DateTime.now().toUtc().toIso8601String(),
    });

    expect(device.online, isTrue);
    expect(device.platformLabel, 'Windows');
    expect(device.printers.length, 1);
    expect(device.printers.first.supportsColor, isFalse);
    expect(device.printers.first.supportsDuplex, isTrue);

    final vm = VelaSpoolViewModel(repository: VelaSpoolRepository());
    vm.selectPrinter(device, device.printers.first);
    vm.updateOptions(const PrintOptions(colorMode: 'color', duplex: 'long_edge'));
    expect(vm.options.colorMode, 'bw');
    expect(vm.options.duplex, 'long_edge');
  });

  testWidgets('Shows Sign in with Gmail screen when signed out', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final vm = VelaSpoolViewModel(repository: VelaSpoolRepository());
    await vm.initialize();

    await tester.pumpWidget(VelaSpoolMobileApp(viewModel: vm));
    await tester.pumpAndSettle();

    expect(find.text('VelaSpool'), findsOneWidget);
    expect(find.text('Sign in with Gmail'), findsNWidgets(2));
    expect(find.text('Pick Your Printer'), findsOneWidget);
  });

  testWidgets('HomeScreen displays easy 3-step print workflow and printer badges', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final vm = VelaSpoolViewModel(repository: VelaSpoolRepository());
    final dev = RemoteDevice(
      deviceId: 'pc-1',
      deviceName: 'Office-PC',
      platform: 'win32',
      hostModeEnabled: true,
      tunnelUrl: 'https://example.trycloudflare.com',
      lanUrls: const [],
      printers: const [
        RemotePrinter(
          name: 'Brother DCP-B7500D',
          company: 'Brother',
          model: 'DCP-B7500D',
          connectionType: 'usb',
          connectionLabel: 'USB',
          supportsColor: false,
          supportsDuplex: true,
          online: true,
          status: 'Normal',
          isDefault: true,
        ),
      ],
      online: true,
      updatedAt: DateTime.now().toUtc().toIso8601String(),
    );
    vm.selectPrinter(dev, dev.printers.first);

    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData.dark(useMaterial3: true),
        home: HomeScreen(viewModel: vm),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Choose Your Printer'), findsOneWidget);
    expect(find.text('Select Document or Photo'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Print Settings'), 200);
    expect(find.text('Print Settings'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Print Now'), 250);
    expect(find.text('Print Now'), findsOneWidget);
  });
}
