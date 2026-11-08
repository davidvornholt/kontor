# Kontor's agent skills in share/kontor/skills/<skill>. passthru.skills names
# them. The command the skills describe runs in the released image on prod-1;
# on a workstation, `kontor` is nix-config's SSH client for the agent door.
{
  lib,
  stdenvNoCC,
  version,
}:
let
  pname = "kontor";
  skills = builtins.attrNames (
    lib.filterAttrs (_name: type: type == "directory") (builtins.readDir ../apps/cli/skills)
  );
in
stdenvNoCC.mkDerivation {
  inherit pname version;
  src = ../apps/cli/skills;
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p "$out/share/${pname}"
    cp -r . "$out/share/${pname}/skills"
    runHook postInstall
  '';
  passthru = { inherit skills; };
  meta = {
    description = "Agent skills for the kontor command";
    platforms = lib.platforms.all;
  };
}
