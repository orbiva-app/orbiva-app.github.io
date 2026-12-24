#!/usr/bin/env bash
# Monta o orbiva.apk na pasta do projeto, com o SDK do Android que o Unity instala. Uso: bash android/montar.sh
# A chave de assinatura fica em android/chave, fora do git. Sem ela, o Android recusa atualizar o app já instalado.
set -euo pipefail
cd "$(dirname "$0")"
VERSAO=${VERSAO:-1}; NOME=${NOME:-1.0}
U=${ANDROID_PLAYER:-$(ls -d "/c/Program Files/Unity/Hub/Editor/"*/Editor/Data/PlaybackEngines/AndroidPlayer | tail -1)}
JAVA="$U/OpenJDK/bin"; T="$U/SDK/build-tools/36.0.0"; JAR="$U/SDK/platforms/android-36/android.jar"
w() { cygpath -m "$1"; }
rm -rf build && mkdir -p build/gen build/classes build/dex
"$T/aapt2" compile --dir res -o build/res.zip
"$T/aapt2" link -o build/base.apk -I "$(w "$JAR")" --manifest AndroidManifest.xml --java build/gen --min-sdk-version 26 --target-sdk-version 36 --version-code "$VERSAO" --version-name "$NOME" --auto-add-overlay build/res.zip
"$JAVA/javac" -Xlint:-options -encoding UTF-8 -source 8 -target 8 -bootclasspath "$(w "$JAR");$(w "$T/core-lambda-stubs.jar")" -d build/classes $(find src build/gen -name '*.java')
"$JAVA/java" -cp "$(w "$T/lib/d8.jar")" com.android.tools.r8.D8 --release --min-api 26 --lib "$(w "$JAR")" --output build/dex $(find build/classes -name '*.class')
cp build/base.apk build/cru.apk
"$JAVA/jar" -uf0 build/cru.apk -C build/dex classes.dex 2>/dev/null || "$JAVA/jar" -uf build/cru.apk -C build/dex classes.dex
"$T/zipalign" -f -p 4 build/cru.apk build/alinhado.apk
if [ ! -f chave/orbiva.jks ]; then
  mkdir -p chave; head -c 24 /dev/urandom | base64 | tr -d '/+=\n' > chave/senha.txt
  "$JAVA/keytool" -genkeypair -keystore chave/orbiva.jks -storetype PKCS12 -storepass:file chave/senha.txt -alias orbiva -keyalg RSA -keysize 3072 -validity 12000 -dname "CN=Orbiva" >/dev/null 2>&1
  echo "chave nova criada em android/chave"
fi
"$JAVA/java" -jar "$(w "$T/lib/apksigner.jar")" sign --ks chave/orbiva.jks --ks-pass file:chave/senha.txt --ks-key-alias orbiva --out ../orbiva.apk build/alinhado.apk
rm -f ../orbiva.apk.idsig
"$JAVA/java" -jar "$(w "$T/lib/apksigner.jar")" verify --verbose ../orbiva.apk | head -5
ls -l ../orbiva.apk
