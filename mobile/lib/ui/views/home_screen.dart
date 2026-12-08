import 'package:flutter/material.dart';
import '../../domain/models/remote_printer.dart';
import '../view_models/velaspool_view_model.dart';

/// Main 3-tab mobile interface (Print, Jobs, Account) designed for clarity.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.viewModel});

  final VelaSpoolViewModel viewModel;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  int _tabIndex = 0;

  @override
  Widget build(BuildContext context) {
    final vm = widget.viewModel;
    return Scaffold(
      appBar: AppBar(
        title: const Row(
          children: [
            Icon(Icons.print_rounded, color: Color(0xFF22D3EE)),
            SizedBox(width: 10),
            Text('VelaSpool', style: TextStyle(fontWeight: FontWeight.w800)),
          ],
        ),
        actions: [
          if (_tabIndex == 0)
            IconButton(
              onPressed: vm.isLoadingDevices ? null : vm.refreshDevices,
              tooltip: 'Refresh printers',
              icon: vm.isLoadingDevices
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.refresh_rounded),
            ),
        ],
      ),
      body: IndexedStack(
        index: _tabIndex,
        children: [
          _PrintTab(
            vm: vm,
            onSent: () => setState(() => _tabIndex = 1),
          ),
          _JobsTab(vm: vm),
          _AccountTab(vm: vm),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (i) => setState(() => _tabIndex = i),
        destinations: [
          const NavigationDestination(
            icon: Icon(Icons.print_outlined),
            selectedIcon: Icon(Icons.print_rounded),
            label: 'Print',
          ),
          NavigationDestination(
            icon: Badge(
              isLabelVisible: vm.jobs.any((j) => !j.isTerminal),
              child: const Icon(Icons.receipt_long_outlined),
            ),
            selectedIcon: const Icon(Icons.receipt_long_rounded),
            label: 'Jobs',
          ),
          const NavigationDestination(
            icon: Icon(Icons.person_outline_rounded),
            selectedIcon: Icon(Icons.person_rounded),
            label: 'Account',
          ),
        ],
      ),
    );
  }
}

class _PrintTab extends StatefulWidget {
  const _PrintTab({required this.vm, required this.onSent});

  final VelaSpoolViewModel vm;
  final VoidCallback onSent;

  @override
  State<_PrintTab> createState() => _PrintTabState();
}

class _PrintTabState extends State<_PrintTab> {
  bool _showAdvanced = false;
  final _pageRangeCtrl = TextEditingController(text: 'all');
  final _watermarkCtrl = TextEditingController();

  @override
  void dispose() {
    _pageRangeCtrl.dispose();
    _watermarkCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final vm = widget.vm;
    final selectedPrinter = vm.selectedPrinter;
    final opts = vm.options;

    return RefreshIndicator(
      onRefresh: vm.refreshDevices,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
        children: [
          // Step 1: Devices & Printers
          _SectionTitle(
            step: '1',
            title: 'Choose Your Printer',
            trailing: TextButton.icon(
              onPressed: vm.isLoadingDevices ? null : vm.refreshDevices,
              icon: const Icon(Icons.sync_rounded, size: 18),
              label: const Text('Refresh'),
            ),
          ),
          if (vm.devices.isEmpty)
            _EmptyBox(
              icon: Icons.desktop_windows_outlined,
              message: vm.isLoadingDevices
                  ? 'Looking for your computers...'
                  : 'No computers found yet. Open VelaSpool on your printer PC and sign in with the same Gmail.',
            )
          else
            ...vm.devices.map((dev) => _DeviceCard(device: dev, vm: vm)),

          const SizedBox(height: 18),

          // Step 2: File Picker
          const _SectionTitle(step: '2', title: 'Select Document or Photo'),
          InkWell(
            onTap: vm.pickFile,
            borderRadius: BorderRadius.circular(16),
            child: Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                color: const Color(0xFF0B1327),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                  color: vm.pickedFileName != null
                      ? const Color(0xFF22D3EE)
                      : const Color(0xFF1E3A5F),
                ),
              ),
              child: Row(
                children: [
                  CircleAvatar(
                    radius: 22,
                    backgroundColor: const Color(0xFF172047),
                    child: Icon(
                      vm.pickedFileName != null
                          ? Icons.description_rounded
                          : Icons.upload_file_rounded,
                      color: const Color(0xFF22D3EE),
                    ),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          vm.pickedFileName ?? 'Tap to choose PDF, Word, Excel, or Photo',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 15,
                            color: Colors.white,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Text(
                          vm.pickedFileName != null
                              ? '${(vm.pickedFileSize / 1024).toStringAsFixed(1)} KB — Ready to print'
                              : 'You can also tap Share -> VelaSpool in WhatsApp or Photos',
                          style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 12.5),
                        ),
                      ],
                    ),
                  ),
                  if (vm.pickedFileName != null)
                    IconButton(
                      onPressed: vm.clearPickedFile,
                      icon: const Icon(Icons.close_rounded, color: Color(0xFF94A3B8)),
                    ),
                ],
              ),
            ),
          ),

          const SizedBox(height: 18),

          // Step 3: Easy Print Options
          const _SectionTitle(step: '3', title: 'Print Settings'),
          Container(
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(
              color: const Color(0xFF0B1327),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: const Color(0xFF1E3A5F)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Copies stepper
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Copies', style: TextStyle(fontWeight: FontWeight.w600, fontSize: 15)),
                    Row(
                      children: [
                        IconButton.filledTonal(
                          onPressed: opts.copies > 1
                              ? () => vm.updateOptions(opts.copyWith(copies: opts.copies - 1))
                              : null,
                          icon: const Icon(Icons.remove_rounded),
                        ),
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 14),
                          child: Text(
                            '${opts.copies}',
                            style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700),
                          ),
                        ),
                        IconButton.filledTonal(
                          onPressed: opts.copies < 50
                              ? () => vm.updateOptions(opts.copyWith(copies: opts.copies + 1))
                              : null,
                          icon: const Icon(Icons.add_rounded),
                        ),
                      ],
                    ),
                  ],
                ),
                const Divider(height: 22),

                // Color vs B&W
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('Color Mode', style: TextStyle(fontWeight: FontWeight.w600)),
                    if (selectedPrinter != null && !selectedPrinter.supportsColor)
                      const Text('B&W Only Printer', style: TextStyle(color: Color(0xFF94A3B8), fontSize: 12)),
                  ],
                ),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  segments: [
                    const ButtonSegment(value: 'bw', label: Text('Black & White')),
                    ButtonSegment(
                      value: 'color',
                      label: const Text('Color'),
                      enabled: selectedPrinter == null || selectedPrinter.supportsColor,
                    ),
                  ],
                  selected: {opts.colorMode},
                  onSelectionChanged: (s) => vm.updateOptions(opts.copyWith(colorMode: s.first)),
                ),
                const SizedBox(height: 16),

                // 1-Sided vs 2-Sided Duplex
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    const Text('2-Sided (Duplex)', style: TextStyle(fontWeight: FontWeight.w600)),
                    if (selectedPrinter != null && !selectedPrinter.supportsDuplex)
                      const Text('1-Sided Only', style: TextStyle(color: Color(0xFF94A3B8), fontSize: 12)),
                  ],
                ),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  segments: [
                    const ButtonSegment(value: 'none', label: Text('1-Sided')),
                    ButtonSegment(
                      value: 'long_edge',
                      label: const Text('2-Sided'),
                      enabled: selectedPrinter == null || selectedPrinter.supportsDuplex,
                    ),
                    ButtonSegment(
                      value: 'short_edge',
                      label: const Text('Flip Short'),
                      enabled: selectedPrinter == null || selectedPrinter.supportsDuplex,
                    ),
                  ],
                  selected: {opts.duplex},
                  onSelectionChanged: (s) => vm.updateOptions(opts.copyWith(duplex: s.first)),
                ),
                const SizedBox(height: 16),

                // Paper Size
                DropdownButtonFormField<String>(
                  initialValue: opts.paperSize,
                  decoration: const InputDecoration(labelText: 'Paper Size'),
                  items: const ['A4', 'Letter', 'Legal', 'A5', 'Executive']
                      .map((p) => DropdownMenuItem(value: p, child: Text(p)))
                      .toList(),
                  onChanged: (v) {
                    if (v != null) vm.updateOptions(opts.copyWith(paperSize: v));
                  },
                ),

                const SizedBox(height: 10),
                TextButton.icon(
                  onPressed: () => setState(() => _showAdvanced = !_showAdvanced),
                  icon: Icon(_showAdvanced ? Icons.expand_less : Icons.expand_more),
                  label: Text(_showAdvanced ? 'Hide More Options' : 'More Options (N-up, Watermark, Pages)'),
                ),

                if (_showAdvanced) ...[
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: DropdownButtonFormField<String>(
                          initialValue: opts.orientation,
                          decoration: const InputDecoration(labelText: 'Orientation'),
                          items: const [
                            DropdownMenuItem(value: 'portrait', child: Text('Portrait')),
                            DropdownMenuItem(value: 'landscape', child: Text('Landscape')),
                          ],
                          onChanged: (v) {
                            if (v != null) vm.updateOptions(opts.copyWith(orientation: v));
                          },
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: DropdownButtonFormField<String>(
                          initialValue: opts.multiplePage,
                          decoration: const InputDecoration(labelText: 'Pages / Sheet'),
                          items: const [
                            DropdownMenuItem(value: 'normal', child: Text('1 per sheet')),
                            DropdownMenuItem(value: '2in1', child: Text('2 in 1')),
                            DropdownMenuItem(value: '4in1', child: Text('4 in 1')),
                          ],
                          onChanged: (v) {
                            if (v != null) vm.updateOptions(opts.copyWith(multiplePage: v));
                          },
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _pageRangeCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Page Range',
                      hintText: 'all or 1-3,5',
                    ),
                    onChanged: (v) => vm.updateOptions(opts.copyWith(pageRange: v)),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _watermarkCtrl,
                    decoration: const InputDecoration(
                      labelText: 'Watermark (Optional)',
                      hintText: 'e.g. CONFIDENTIAL',
                    ),
                    onChanged: (v) => vm.updateOptions(opts.copyWith(watermark: v)),
                  ),
                ],
              ],
            ),
          ),

          const SizedBox(height: 16),

          if (vm.errorMessage != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(
                vm.errorMessage!,
                style: const TextStyle(color: Color(0xFFF87171), fontWeight: FontWeight.w600),
              ),
            ),

          if (vm.statusMessage != null && vm.errorMessage == null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(
                vm.statusMessage!,
                style: const TextStyle(color: Color(0xFF34D399), fontWeight: FontWeight.w600),
              ),
            ),

          SizedBox(
            height: 54,
            child: FilledButton.icon(
              onPressed: vm.isSending
                  ? null
                  : () async {
                      final ok = await vm.sendPrintJob();
                      if (ok && mounted) {
                        widget.onSent();
                      }
                    },
              icon: vm.isSending
                  ? const SizedBox(
                      width: 20,
                      height: 20,
                      child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                    )
                  : const Icon(Icons.print_rounded),
              label: Text(
                vm.isSending ? 'Sending to Printer...' : 'Print Now',
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _DeviceCard extends StatelessWidget {
  const _DeviceCard({required this.device, required this.vm});

  final RemoteDevice device;
  final VelaSpoolViewModel vm;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: const Color(0xFF0B1327),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFF1E3A5F)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Row(
                children: [
                  const Icon(Icons.computer_rounded, size: 18, color: Color(0xFFA5B4FC)),
                  const SizedBox(width: 8),
                  Text(
                    device.deviceName,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                  ),
                ],
              ),
              Row(
                children: [
                  _ChipBadge(label: device.platformLabel, color: const Color(0xFF1E293B)),
                  const SizedBox(width: 6),
                  _ChipBadge(
                    label: device.online ? 'Online' : 'Offline',
                    color: device.online ? const Color(0xFF064E3B) : const Color(0xFF450A0A),
                    textColor: device.online ? const Color(0xFF6EE7B7) : const Color(0xFFFCA5A5),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 10),
          if (!device.hostModeEnabled || device.printers.isEmpty)
            Text(
              device.hostModeEnabled ? 'No shared printers detected.' : 'Printer sharing is turned off.',
              style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13),
            )
          else
            ...device.printers.map((prn) {
              final selected = vm.selectedDevice?.deviceId == device.deviceId &&
                  vm.selectedPrinter?.name == prn.name;
              return InkWell(
                onTap: () => vm.selectPrinter(device, prn),
                borderRadius: BorderRadius.circular(12),
                child: Container(
                  width: double.infinity,
                  margin: const EdgeInsets.only(top: 8),
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: selected ? const Color(0xFF172047) : const Color(0xFF111C38),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: selected ? const Color(0xFF22D3EE) : const Color(0xFF1E293B),
                      width: selected ? 1.8 : 1,
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        mainAxisAlignment: MainAxisAlignment.spaceBetween,
                        children: [
                          Expanded(
                            child: Text(
                              prn.name,
                              style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                            ),
                          ),
                          if (selected)
                            const Icon(Icons.check_circle_rounded, color: Color(0xFF22D3EE), size: 20),
                        ],
                      ),
                      const SizedBox(height: 3),
                      Text(
                        '${prn.company} · ${prn.model}',
                        style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 12.5),
                      ),
                      const SizedBox(height: 8),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          _ChipBadge(
                            label: prn.supportsColor ? 'Color + B&W' : 'B&W Only',
                            color: prn.supportsColor
                                ? const Color(0xFF451A03)
                                : const Color(0xFF1E293B),
                            textColor: prn.supportsColor
                                ? const Color(0xFFFDE68A)
                                : const Color(0xFFCBD5E1),
                          ),
                          _ChipBadge(
                            label: prn.supportsDuplex ? '2-Sided Duplex' : '1-Sided',
                            color: prn.supportsDuplex
                                ? const Color(0xFF0A273B)
                                : const Color(0xFF1E293B),
                            textColor: prn.supportsDuplex
                                ? const Color(0xFF67E8F9)
                                : const Color(0xFFCBD5E1),
                          ),
                          _ChipBadge(
                            label: prn.connectionLabel,
                            color: const Color(0xFF1E293B),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }
}

class _JobsTab extends StatelessWidget {
  const _JobsTab({required this.vm});

  final VelaSpoolViewModel vm;

  @override
  Widget build(BuildContext context) {
    if (vm.jobs.isEmpty) {
      return const Center(
        child: Padding(
          padding: EdgeInsets.all(24),
          child: _EmptyBox(
            icon: Icons.receipt_long_outlined,
            message: 'No print jobs yet. Print a file from the Print tab or Share from any app.',
          ),
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: vm.pollActiveJobs,
      child: ListView.builder(
        padding: const EdgeInsets.all(16),
        itemCount: vm.jobs.length,
        itemBuilder: (context, index) {
          final job = vm.jobs[index];
          final isDone = job.status == 'completed';
          final isFail = job.status == 'failed';
          return Container(
            margin: const EdgeInsets.only(bottom: 10),
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: const Color(0xFF0B1327),
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: const Color(0xFF1E3A5F)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Expanded(
                      child: Text(
                        job.filename,
                        style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    _ChipBadge(
                      label: job.status.toUpperCase(),
                      color: isDone
                          ? const Color(0xFF064E3B)
                          : isFail
                              ? const Color(0xFF450A0A)
                              : const Color(0xFF172047),
                      textColor: isDone
                          ? const Color(0xFF6EE7B7)
                          : isFail
                              ? const Color(0xFFFCA5A5)
                              : const Color(0xFFA5B4FC),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  '${job.targetDeviceName} -> ${job.printerName} (${job.trackingCode})',
                  style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 12.5),
                ),
                if (job.statusDetail.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    job.statusDetail,
                    style: const TextStyle(color: Color(0xFFCBD5E1), fontSize: 12.5),
                  ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }
}

class _AccountTab extends StatelessWidget {
  const _AccountTab({required this.vm});

  final VelaSpoolViewModel vm;

  @override
  Widget build(BuildContext context) {
    final user = vm.session;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: const Color(0xFF0B1327),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: const Color(0xFF1E3A5F)),
          ),
          child: Row(
            children: [
              CircleAvatar(
                radius: 26,
                backgroundColor: const Color(0xFF4F46E5),
                child: Text(
                  (user?.displayName.isNotEmpty == true ? user!.displayName[0] : 'G').toUpperCase(),
                  style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold, color: Colors.white),
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      user?.displayName ?? 'Gmail Account',
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      user?.email ?? '',
                      style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 16),
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            color: const Color(0xFF0B1327),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: const Color(0xFF1E3A5F)),
          ),
          child: const Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Print From Any App on Your Phone',
                style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
              ),
              SizedBox(height: 6),
              Text(
                'Open any PDF, photo, or document in WhatsApp, Photos, Mail, or Files, tap Share (or Open With), and choose VelaSpool to print immediately.',
                style: TextStyle(color: Color(0xFF94A3B8), fontSize: 13, height: 1.4),
              ),
              SizedBox(height: 12),
              Text(
                'Privacy & Zero Storage',
                style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
              ),
              SizedBox(height: 4),
              Text(
                'Your files stream directly to your printer computer and are deleted automatically after printing finishes.',
                style: TextStyle(color: Color(0xFF34D399), fontSize: 13, height: 1.4),
              ),
            ],
          ),
        ),
        const SizedBox(height: 22),
        SizedBox(
          height: 50,
          child: OutlinedButton.icon(
            onPressed: vm.signOut,
            style: OutlinedButton.styleFrom(
              foregroundColor: const Color(0xFFF87171),
              side: const BorderSide(color: Color(0xFFF87171)),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
            ),
            icon: const Icon(Icons.logout_rounded),
            label: const Text('Sign Out & Clear Local Data', style: TextStyle(fontWeight: FontWeight.w700)),
          ),
        ),
      ],
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle({required this.step, required this.title, this.trailing});

  final String step;
  final String title;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        children: [
          CircleAvatar(
            radius: 13,
            backgroundColor: const Color(0xFF4F46E5),
            child: Text(step, style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.bold)),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              title,
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            ),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

class _ChipBadge extends StatelessWidget {
  const _ChipBadge({
    required this.label,
    required this.color,
    this.textColor = const Color(0xFFCBD5E1),
  });

  final String label;
  final Color color;
  final Color textColor;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        style: TextStyle(color: textColor, fontSize: 11, fontWeight: FontWeight.w700),
      ),
    );
  }
}

class _EmptyBox extends StatelessWidget {
  const _EmptyBox({required this.icon, required this.message});

  final IconData icon;
  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(22),
      decoration: BoxDecoration(
        color: const Color(0xFF0B1327),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFF1E3A5F)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 34, color: const Color(0xFF64748B)),
          const SizedBox(height: 10),
          Text(
            message,
            textAlign: TextAlign.center,
            style: const TextStyle(color: Color(0xFF94A3B8), fontSize: 13.5),
          ),
        ],
      ),
    );
  }
}
