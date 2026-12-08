import 'package:flutter/material.dart';
import 'data/repositories/velaspool_repository.dart';
import 'data/services/share_intent_service.dart';
import 'ui/view_models/velaspool_view_model.dart';
import 'ui/views/home_screen.dart';
import 'ui/views/sign_in_view.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final repository = VelaSpoolRepository();
  final shareService = ShareIntentService();
  final viewModel = VelaSpoolViewModel(
    repository: repository,
    shareService: shareService,
  )..initialize();

  runApp(VelaSpoolMobileApp(viewModel: viewModel));
}

/// Root Material 3 application widget for VelaSpool Android & iOS.
class VelaSpoolMobileApp extends StatelessWidget {
  const VelaSpoolMobileApp({super.key, required this.viewModel});

  final VelaSpoolViewModel viewModel;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'VelaSpool',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        brightness: Brightness.dark,
        useMaterial3: true,
        scaffoldBackgroundColor: const Color(0xFF040712),
        colorScheme: const ColorScheme.dark(
          primary: Color(0xFF6366F1),
          secondary: Color(0xFF22D3EE),
          surface: Color(0xFF0B1327),
        ),
        appBarTheme: const AppBarTheme(
          backgroundColor: Color(0xFF040712),
          surfaceTintColor: Colors.transparent,
        ),
        navigationBarTheme: const NavigationBarThemeData(
          backgroundColor: Color(0xFF080E21),
          indicatorColor: Color(0xFF1E293B),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: const Color(0xFF111C38),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: const BorderSide(color: Color(0xFF1E3A5F)),
          ),
        ),
      ),
      home: ListenableBuilder(
        listenable: viewModel,
        builder: (context, _) {
          if (viewModel.isInitializing) {
            return const Scaffold(
              body: Center(child: CircularProgressIndicator()),
            );
          }
          if (viewModel.session == null) {
            return SignInView(viewModel: viewModel);
          }
          return HomeScreen(viewModel: viewModel);
        },
      ),
    );
  }
}
