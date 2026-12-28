{ lib, pkgs, ... }:

{
  packages = [
    pkgs.just
    pkgs.nodejs_22
  ];

  # Playwright's downloaded Linux browser depends on a loader NixOS does not provide.
  env = lib.mkIf pkgs.stdenv.hostPlatform.isLinux {
    FP10_CHROMIUM_EXECUTABLE = lib.getExe pkgs.chromium;
  };
}
