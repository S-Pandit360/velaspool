import 'dart:convert';

/// Hardware details and capabilities auto-detected for a remote printer.
class RemotePrinter {
  final String name;
  final String company;
  final String model;
  final String connectionType;
  final String connectionLabel;
  final bool supportsColor;
  final bool supportsDuplex;
  final bool online;
  final String status;
  final bool isDefault;

  const RemotePrinter({
    required this.name,
    required this.company,
    required this.model,
    required this.connectionType,
    required this.connectionLabel,
    required this.supportsColor,
    required this.supportsDuplex,
    required this.online,
    required this.status,
    required this.isDefault,
  });

  factory RemotePrinter.fromJson(Map<String, dynamic> json) {
    return RemotePrinter(
      name: (json['name'] ?? '').toString(),
      company: (json['company'] ?? 'Generic').toString(),
      model: (json['model'] ?? json['name'] ?? 'Printer').toString(),
      connectionType: (json['connectionType'] ?? 'local').toString(),
      connectionLabel: (json['connectionLabel'] ?? 'Local').toString(),
      supportsColor: json['supportsColor'] == true,
      supportsDuplex: json['supportsDuplex'] == true,
      online: json['online'] != false,
      status: (json['status'] ?? 'Normal').toString(),
      isDefault: json['isDefault'] == true,
    );
  }
}

/// Host computer registered under the same Gmail account.
class RemoteDevice {
  final String deviceId;
  final String deviceName;
  final String platform;
  final bool hostModeEnabled;
  final String tunnelUrl;
  final List<String> lanUrls;
  final List<RemotePrinter> printers;
  final bool online;
  final String updatedAt;

  const RemoteDevice({
    required this.deviceId,
    required this.deviceName,
    required this.platform,
    required this.hostModeEnabled,
    required this.tunnelUrl,
    required this.lanUrls,
    required this.printers,
    required this.online,
    required this.updatedAt,
  });

  String get platformLabel {
    switch (platform.toLowerCase()) {
      case 'darwin':
        return 'macOS';
      case 'linux':
        return 'Linux';
      default:
        return 'Windows';
    }
  }

  factory RemoteDevice.fromJson(Map<String, dynamic> json) {
    final lanRaw = json['lanUrlsJson'];
    final printersRaw = json['printersJson'];

    List<String> parsedLan = [];
    if (lanRaw is String && lanRaw.isNotEmpty) {
      try {
        parsedLan = (jsonDecode(lanRaw) as List<dynamic>)
            .map((e) => e.toString())
            .toList();
      } catch (_) {}
    }

    List<RemotePrinter> parsedPrinters = [];
    if (printersRaw is String && printersRaw.isNotEmpty) {
      try {
        parsedPrinters = (jsonDecode(printersRaw) as List<dynamic>)
            .whereType<Map<String, dynamic>>()
            .map(RemotePrinter.fromJson)
            .toList();
      } catch (_) {}
    }

    final updatedStr = (json['updatedAt'] ?? '').toString();
    final updatedDt = DateTime.tryParse(updatedStr);
    final isOnline = updatedDt != null &&
        DateTime.now().toUtc().difference(updatedDt.toUtc()).inSeconds < 420;

    return RemoteDevice(
      deviceId: (json['deviceId'] ?? '').toString(),
      deviceName: (json['deviceName'] ?? 'Computer').toString(),
      platform: (json['platform'] ?? 'win32').toString(),
      hostModeEnabled: json['hostModeEnabled'] == true,
      tunnelUrl: (json['tunnelUrl'] ?? '').toString(),
      lanUrls: parsedLan,
      printers: parsedPrinters,
      online: isOnline,
      updatedAt: updatedStr,
    );
  }
}
