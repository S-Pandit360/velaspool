import 'dart:convert';

/// Authenticated Gmail / Firebase session stored on the mobile device.
class AuthSession {
  final String uid;
  final String email;
  final String displayName;
  final String photoUrl;
  final String idToken;
  final String refreshToken;
  final int expiresAt;

  const AuthSession({
    required this.uid,
    required this.email,
    required this.displayName,
    required this.photoUrl,
    required this.idToken,
    required this.refreshToken,
    required this.expiresAt,
  });

  bool get isExpiringSoon =>
      DateTime.now().millisecondsSinceEpoch > expiresAt - 120000;

  AuthSession copyWith({
    String? idToken,
    String? refreshToken,
    int? expiresAt,
  }) {
    return AuthSession(
      uid: uid,
      email: email,
      displayName: displayName,
      photoUrl: photoUrl,
      idToken: idToken ?? this.idToken,
      refreshToken: refreshToken ?? this.refreshToken,
      expiresAt: expiresAt ?? this.expiresAt,
    );
  }

  Map<String, dynamic> toJson() => {
        'uid': uid,
        'email': email,
        'displayName': displayName,
        'photoURL': photoUrl,
        'idToken': idToken,
        'refreshToken': refreshToken,
        'expiresAt': expiresAt,
      };

  factory AuthSession.fromJson(Map<String, dynamic> json) {
    return AuthSession(
      uid: (json['uid'] ?? '').toString(),
      email: (json['email'] ?? '').toString(),
      displayName: (json['displayName'] ?? json['email'] ?? 'User').toString(),
      photoUrl: (json['photoURL'] ?? json['photoUrl'] ?? '').toString(),
      idToken: (json['idToken'] ?? '').toString(),
      refreshToken: (json['refreshToken'] ?? '').toString(),
      expiresAt: (json['expiresAt'] as num?)?.toInt() ??
          (DateTime.now().millisecondsSinceEpoch + 3500000),
    );
  }

  static AuthSession fromBase64Url(String encoded) {
    final normalized = base64Url.normalize(encoded.trim());
    final rawJson = utf8.decode(base64Url.decode(normalized));
    final map = jsonDecode(rawJson) as Map<String, dynamic>;
    return AuthSession.fromJson(map);
  }
}
