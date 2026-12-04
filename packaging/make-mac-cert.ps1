<#
Makes the Afterglow Mac signing certificate (free, self-signed) and tells you
what to paste into which GitHub secret. Run it ONCE, on Windows:

    powershell -ExecutionPolicy Bypass -File packaging\make-mac-cert.ps1

Why: macOS keeps an app's permissions (controlling Music, audio capture) only
while the app is signed the same way. Ad-hoc signing changes with every build,
so every update looked like a new app. Signed with this certificate, every
version looks like the same app: permissions survive updates, and the app's
updater (electron/lib/updates.js) installs only versions signed with it.

It writes, OUTSIDE the repository, to %USERPROFILE%\Afterglow-mac-signing\:
  afterglow-mac-signing.p12   the certificate and its private key
  password.txt                the password protecting the .p12
  github-secret-MAC_CERT_P12_BASE64.txt   the .p12 as text, for GitHub
Keep the .p12 and the password safe (a password manager is ideal). If they are
lost, a new certificate means Mac users approve the permissions once more, and
their copies offer the download page for that one update.

It refuses to overwrite an existing certificate (that would break the chain
described above); -Force makes a new one anyway.
Never commit any of these files. Needs nothing but Windows PowerShell.
#>
param(
    [string]$OutDir = (Join-Path $env:USERPROFILE 'Afterglow-mac-signing'),
    [int]$Years = 25,
    [switch]$Force
)
$ErrorActionPreference = 'Stop'

$p12Path = Join-Path $OutDir 'afterglow-mac-signing.p12'
$passPath = Join-Path $OutDir 'password.txt'
$b64Path = Join-Path $OutDir 'github-secret-MAC_CERT_P12_BASE64.txt'

if ((Test-Path $p12Path) -and -not $Force) {
    Write-Host "A certificate already exists: $p12Path" -ForegroundColor Yellow
    Write-Host 'Use that one (its secret text is in github-secret-MAC_CERT_P12_BASE64.txt).'
    Write-Host 'A new certificate makes every Mac ask for its permissions again. To do it anyway: add -Force.'
    exit 1
}
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([IO.Path]::GetFullPath($OutDir).StartsWith($repo, [StringComparison]::OrdinalIgnoreCase)) {
    throw "OutDir must be outside the repository ($repo): these files must never be committed."
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# A self-signed code-signing certificate: RSA 3072, SHA-256, "Code Signing"
# extended key usage, not a CA.
$rsa = New-Object System.Security.Cryptography.RSACng 3072
$subject = New-Object System.Security.Cryptography.X509Certificates.X500DistinguishedName 'CN=Afterglow Mac signing, O=Afterglow'
$req = New-Object System.Security.Cryptography.X509Certificates.CertificateRequest(
    $subject, $rsa,
    [System.Security.Cryptography.HashAlgorithmName]::SHA256,
    [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
$req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension($false, $false, 0, $true)))
$req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509KeyUsageExtension(
    [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true)))
$eku = New-Object System.Security.Cryptography.OidCollection
$eku.Add((New-Object System.Security.Cryptography.Oid '1.3.6.1.5.5.7.3.3', 'Code Signing')) | Out-Null
$req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension($eku, $true)))
$req.CertificateExtensions.Add((New-Object System.Security.Cryptography.X509Certificates.X509SubjectKeyIdentifierExtension($req.PublicKey, $false)))
$now = [DateTimeOffset]::UtcNow.AddMinutes(-5)
$cert = $req.CreateSelfSigned($now, $now.AddYears($Years))

# A random password (letters and digits only: easy to paste).
$chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'.ToCharArray()
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$password = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })

# Windows PowerShell exports the .p12 with 3DES/SHA-1, which macOS's
# `security import` reads (it can't read every newer encryption).
$pfx = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx, $password)
[IO.File]::WriteAllBytes($p12Path, $pfx)
[IO.File]::WriteAllText($passPath, $password)
$b64 = [Convert]::ToBase64String($pfx)
[IO.File]::WriteAllText($b64Path, $b64)

Write-Host ''
Write-Host "Made the Afterglow Mac signing certificate (valid until $($cert.NotAfter.ToString('yyyy-MM-dd')))." -ForegroundColor Green
Write-Host "  SHA-1: $($cert.Thumbprint)"
Write-Host "  Files: $OutDir"
Write-Host ''
Write-Host 'Now add two secrets on GitHub: the repository > Settings > Secrets and variables >'
Write-Host 'Actions > New repository secret.'
Write-Host ''
Write-Host '  1. Name:  MAC_CERT_P12_BASE64' -ForegroundColor Cyan
Write-Host "     Value: everything in $b64Path"
Write-Host '            (it is on your clipboard now: paste it)'
Write-Host '  2. Name:  MAC_CERT_PASSWORD' -ForegroundColor Cyan
Write-Host "     Value: $password"
Write-Host "            (also in $passPath)"
Write-Host ''
Write-Host 'Then keep the .p12 and the password somewhere safe (a password manager) and'
Write-Host 'delete the github-secret text file. Never commit any of these files.'
try { Set-Clipboard -Value $b64 } catch { Write-Host '(could not copy to the clipboard; open the text file instead)' }
