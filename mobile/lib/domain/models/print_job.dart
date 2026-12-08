/// User-selected print settings sent to the remote Host PC.
class PrintOptions {
  final int copies;
  final String colorMode; // 'bw' | 'color'
  final String duplex; // 'none' | 'long_edge' | 'short_edge'
  final String paperSize;
  final String orientation; // 'portrait' | 'landscape'
  final String multiplePage; // 'normal' | '2in1' | '4in1'
  final String scaling; // 'fit' | 'shrink' | 'noscale'
  final String pageRange;
  final String watermark;

  const PrintOptions({
    this.copies = 1,
    this.colorMode = 'bw',
    this.duplex = 'none',
    this.paperSize = 'A4',
    this.orientation = 'portrait',
    this.multiplePage = 'normal',
    this.scaling = 'fit',
    this.pageRange = 'all',
    this.watermark = '',
  });

  PrintOptions copyWith({
    int? copies,
    String? colorMode,
    String? duplex,
    String? paperSize,
    String? orientation,
    String? multiplePage,
    String? scaling,
    String? pageRange,
    String? watermark,
  }) {
    return PrintOptions(
      copies: copies ?? this.copies,
      colorMode: colorMode ?? this.colorMode,
      duplex: duplex ?? this.duplex,
      paperSize: paperSize ?? this.paperSize,
      orientation: orientation ?? this.orientation,
      multiplePage: multiplePage ?? this.multiplePage,
      scaling: scaling ?? this.scaling,
      pageRange: pageRange ?? this.pageRange,
      watermark: watermark ?? this.watermark,
    );
  }
}

/// Outgoing remote print job tracked in the mobile app.
class RemotePrintJob {
  final String localId;
  final String remoteJobId;
  final String trackingCode;
  final String filename;
  final String targetDeviceId;
  final String targetDeviceName;
  final String printerName;
  final String status;
  final String statusDetail;
  final String createdAt;

  const RemotePrintJob({
    required this.localId,
    required this.remoteJobId,
    required this.trackingCode,
    required this.filename,
    required this.targetDeviceId,
    required this.targetDeviceName,
    required this.printerName,
    required this.status,
    required this.statusDetail,
    required this.createdAt,
  });

  bool get isTerminal =>
      status == 'completed' || status == 'failed' || status == 'expired' || status == 'rejected';

  RemotePrintJob copyWith({
    String? status,
    String? statusDetail,
  }) {
    return RemotePrintJob(
      localId: localId,
      remoteJobId: remoteJobId,
      trackingCode: trackingCode,
      filename: filename,
      targetDeviceId: targetDeviceId,
      targetDeviceName: targetDeviceName,
      printerName: printerName,
      status: status ?? this.status,
      statusDetail: statusDetail ?? this.statusDetail,
      createdAt: createdAt,
    );
  }

  Map<String, dynamic> toJson() => {
        'localId': localId,
        'remoteJobId': remoteJobId,
        'trackingCode': trackingCode,
        'filename': filename,
        'targetDeviceId': targetDeviceId,
        'targetDeviceName': targetDeviceName,
        'printerName': printerName,
        'status': status,
        'statusDetail': statusDetail,
        'createdAt': createdAt,
      };

  factory RemotePrintJob.fromJson(Map<String, dynamic> json) {
    return RemotePrintJob(
      localId: (json['localId'] ?? '').toString(),
      remoteJobId: (json['remoteJobId'] ?? '').toString(),
      trackingCode: (json['trackingCode'] ?? '').toString(),
      filename: (json['filename'] ?? 'Document').toString(),
      targetDeviceId: (json['targetDeviceId'] ?? '').toString(),
      targetDeviceName: (json['targetDeviceName'] ?? 'Printer PC').toString(),
      printerName: (json['printerName'] ?? '').toString(),
      status: (json['status'] ?? 'queued').toString(),
      statusDetail: (json['statusDetail'] ?? '').toString(),
      createdAt: (json['createdAt'] ?? DateTime.now().toIso8601String()).toString(),
    );
  }
}
