import 'dart:async';
import 'dart:io';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import '../../data/repositories/velaspool_repository.dart';
import '../../data/services/share_intent_service.dart';
import '../../domain/models/auth_session.dart';
import '../../domain/models/print_job.dart';
import '../../domain/models/remote_printer.dart';

/// Presentation ViewModel managing VelaSpool mobile authentication, devices, and printing.
class VelaSpoolViewModel extends ChangeNotifier {
  VelaSpoolViewModel({
    required VelaSpoolRepository repository,
    ShareIntentService? shareService,
  })  : _repository = repository,
        _shareService = shareService;

  final VelaSpoolRepository _repository;
  final ShareIntentService? _shareService;

  AuthSession? _session;
  AuthSession? get session => _session;

  List<RemoteDevice> _devices = [];
  List<RemoteDevice> get devices => _devices;

  RemoteDevice? _selectedDevice;
  RemoteDevice? get selectedDevice => _selectedDevice;

  RemotePrinter? _selectedPrinter;
  RemotePrinter? get selectedPrinter => _selectedPrinter;

  String? _pickedFilePath;
  String? get pickedFilePath => _pickedFilePath;

  String? _pickedFileName;
  String? get pickedFileName => _pickedFileName;

  int _pickedFileSize = 0;
  int get pickedFileSize => _pickedFileSize;

  PrintOptions _options = const PrintOptions();
  PrintOptions get options => _options;

  List<RemotePrintJob> _jobs = [];
  List<RemotePrintJob> get jobs => _jobs;

  bool _isInitializing = true;
  bool get isInitializing => _isInitializing;

  bool _isSigningIn = false;
  bool get isSigningIn => _isSigningIn;

  bool _isLoadingDevices = false;
  bool get isLoadingDevices => _isLoadingDevices;

  bool _isSending = false;
  bool get isSending => _isSending;

  String? _errorMessage;
  String? get errorMessage => _errorMessage;

  String? _statusMessage;
  String? get statusMessage => _statusMessage;

  Timer? _jobPollTimer;
  StreamSubscription<SharedFilePayload>? _shareSub;

  Future<void> initialize() async {
    _isInitializing = true;
    notifyListeners();

    try {
      _session = await _repository.loadSession();
      _jobs = await _repository.loadJobs();

      if (_shareService != null) {
        _shareService.init();
        _shareSub = _shareService.onFileShared.listen(_applySharedFile);
        final initial = await _shareService.getInitialSharedFile();
        if (initial != null) {
          _applySharedFile(initial);
        }
      }

      if (_session != null) {
        await refreshDevices();
        _startJobPoller();
      }
    } finally {
      _isInitializing = false;
      notifyListeners();
    }
  }

  void _applySharedFile(SharedFilePayload payload) {
    _pickedFilePath = payload.path;
    _pickedFileName = payload.name;
    _pickedFileSize = payload.size;
    _statusMessage = 'Ready to print "${payload.name}"';
    _errorMessage = null;
    notifyListeners();
  }

  Future<void> signInWithGmail() async {
    _isSigningIn = true;
    _errorMessage = null;
    _statusMessage = null;
    notifyListeners();

    try {
      _session = await _repository.signInWithGmail();
      await refreshDevices();
      _startJobPoller();
    } catch (e) {
      _errorMessage = e.toString().replaceFirst('Exception: ', '');
    } finally {
      _isSigningIn = false;
      notifyListeners();
    }
  }

  Future<void> signOut() async {
    _jobPollTimer?.cancel();
    _jobPollTimer = null;
    await _repository.signOutAndClearAll();
    _session = null;
    _devices = [];
    _selectedDevice = null;
    _selectedPrinter = null;
    _jobs = [];
    clearPickedFile();
    notifyListeners();
  }

  Future<void> refreshDevices() async {
    final current = _session;
    if (current == null) return;

    _isLoadingDevices = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final list = await _repository.fetchDevices(current);
      _devices = list;

      if (_selectedDevice != null && _selectedPrinter != null) {
        final refreshedDev = list.where((d) => d.deviceId == _selectedDevice!.deviceId).firstOrNull;
        final refreshedPrn = refreshedDev?.printers
            .where((p) => p.name == _selectedPrinter!.name)
            .firstOrNull;
        if (refreshedDev != null && refreshedPrn != null) {
          _selectedDevice = refreshedDev;
          _selectedPrinter = refreshedPrn;
        } else {
          _autoSelectFirstAvailable();
        }
      } else {
        _autoSelectFirstAvailable();
      }
    } catch (e) {
      _errorMessage = e.toString().replaceFirst('Exception: ', '');
    } finally {
      _isLoadingDevices = false;
      notifyListeners();
    }
  }

  void _autoSelectFirstAvailable() {
    _selectedDevice = null;
    _selectedPrinter = null;
    for (final dev in _devices) {
      if (dev.online && dev.hostModeEnabled && dev.printers.isNotEmpty) {
        final def = dev.printers.where((p) => p.isDefault).firstOrNull ?? dev.printers.first;
        selectPrinter(dev, def);
        return;
      }
    }
  }

  void selectPrinter(RemoteDevice device, RemotePrinter printer) {
    _selectedDevice = device;
    _selectedPrinter = printer;
    _options = _options.copyWith(
      colorMode: printer.supportsColor ? _options.colorMode : 'bw',
      duplex: printer.supportsDuplex ? _options.duplex : 'none',
    );
    _errorMessage = null;
    notifyListeners();
  }

  Future<void> pickFile() async {
    _errorMessage = null;
    final picked = await FilePicker.pickFile(
      type: FileType.custom,
      allowedExtensions: ['pdf', 'docx', 'doc', 'xlsx', 'xls', 'jpg', 'jpeg', 'png', 'txt'],
    );
    if (picked == null) return;

    String? resolvedPath = picked.path;
    int resolvedSize = picked.lengthSync() ?? (await picked.length()) ?? 0;

    if (resolvedPath == null) {
      final bytes = await picked.readAsBytes();
      final safeName = picked.name.replaceAll(RegExp(r'[^a-zA-Z0-9._-]'), '_');
      final tmp = File(
        '${Directory.systemTemp.path}${Platform.pathSeparator}velaspool-${DateTime.now().millisecondsSinceEpoch}-$safeName',
      );
      await tmp.writeAsBytes(bytes, flush: true);
      resolvedPath = tmp.path;
      resolvedSize = bytes.length;
    }

    _pickedFilePath = resolvedPath;
    _pickedFileName = picked.name;
    _pickedFileSize = resolvedSize;
    _statusMessage = 'Selected ${picked.name}';
    notifyListeners();
  }

  void clearPickedFile() {
    _pickedFilePath = null;
    _pickedFileName = null;
    _pickedFileSize = 0;
    notifyListeners();
  }

  void updateOptions(PrintOptions next) {
    final prn = _selectedPrinter;
    _options = next.copyWith(
      copies: next.copies.clamp(1, 50),
      colorMode: (prn != null && !prn.supportsColor) ? 'bw' : next.colorMode,
      duplex: (prn != null && !prn.supportsDuplex) ? 'none' : next.duplex,
    );
    notifyListeners();
  }

  Future<bool> sendPrintJob() async {
    final currentSession = _session;
    final dev = _selectedDevice;
    final prn = _selectedPrinter;
    final path = _pickedFilePath;
    final name = _pickedFileName;

    if (currentSession == null) {
      _errorMessage = 'Please sign in with Gmail first.';
      notifyListeners();
      return false;
    }
    if (dev == null || prn == null) {
      _errorMessage = 'Please choose a computer and printer first.';
      notifyListeners();
      return false;
    }
    if (path == null || name == null || !File(path).existsSync()) {
      _errorMessage = 'Please select a document or photo to print.';
      notifyListeners();
      return false;
    }

    _isSending = true;
    _errorMessage = null;
    _statusMessage = 'Sending $name to ${dev.deviceName}...';
    notifyListeners();

    try {
      final job = await _repository.sendPrintFile(
        session: currentSession,
        device: dev,
        printer: prn,
        filePath: path,
        filename: name,
        options: _options,
      );

      _jobs = [job, ..._jobs];
      await _repository.saveJobs(_jobs);
      _statusMessage = 'Sent! Tracking ${job.trackingCode}';
      clearPickedFile();
      _startJobPoller();
      return true;
    } catch (e) {
      _errorMessage = e.toString().replaceFirst('Exception: ', '');
      _statusMessage = null;
      return false;
    } finally {
      _isSending = false;
      notifyListeners();
    }
  }

  void _startJobPoller() {
    _jobPollTimer?.cancel();
    _jobPollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      pollActiveJobs();
    });
  }

  Future<void> pollActiveJobs() async {
    final currentSession = _session;
    if (currentSession == null) return;
    final hasActive = _jobs.any((j) => !j.isTerminal);
    if (!hasActive) return;

    bool changed = false;
    final updated = <RemotePrintJob>[];

    for (final job in _jobs) {
      if (job.isTerminal) {
        updated.add(job);
        continue;
      }
      final dev = _devices.where((d) => d.deviceId == job.targetDeviceId).firstOrNull;
      if (dev == null) {
        updated.add(job);
        continue;
      }
      try {
        final next = await _repository.pollJobStatus(
          session: currentSession,
          device: dev,
          job: job,
        );
        if (next.status != job.status || next.statusDetail != job.statusDetail) {
          changed = true;
        }
        updated.add(next);
      } catch (_) {
        updated.add(job);
      }
    }

    if (changed) {
      _jobs = updated;
      await _repository.saveJobs(_jobs);
      notifyListeners();
    }
  }

  @override
  void dispose() {
    _jobPollTimer?.cancel();
    _shareSub?.cancel();
    super.dispose();
  }
}
