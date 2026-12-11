Pod::Spec.new do |s|
  s.name = 'LuluHost'
  s.version = '1.0.0'
  s.summary = 'Lulu business runtime'
  s.description = 'Native access to the app-owned QuickJS business thread.'
  s.author = 'Lulu'
  s.homepage = 'https://github.com/GrinZero/lulu'
  s.source = { :git => 'https://github.com/GrinZero/lulu.git' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'

  s.source_files = '*.{swift,h}'
  s.public_header_files = 'lulu_host.h'
  s.vendored_frameworks = 'Generated/LuluBusiness.xcframework'
  resources = ['Generated/lulu-business.mjs', 'Generated/alpine-fakefs.tar.gz',
               'Generated/ThirdPartyLicenses']
  # Codex CLI 默认按需下载，只有显式 `LULU_BUNDLE_CODEX=1` 的发行包才带 LinuxTools。
  resource_dir = File.join(__dir__, 'Generated/LinuxTools')
  resources << 'Generated/LinuxTools' if File.directory?(resource_dir)
  s.resources = resources
  s.frameworks = 'Foundation', 'Security', 'SystemConfiguration', 'UIKit', 'AVFoundation', 'Accelerate', 'UserNotifications', 'WebKit', 'CoreMotion', 'CoreMedia', 'CoreVideo', 'CoreGraphics', 'QuartzCore', 'ImageIO', 'VideoToolbox'
  s.libraries = 'c++'
end
