import fs from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('Uso: node scripts/patch-android-signing.mjs <percorso build.gradle.kts>');
  process.exit(1);
}

const required = ['ANDROID_KEYSTORE_PATH', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  console.error(`Variabili mancanti per la firma Android: ${missing.join(', ')}`);
  process.exit(1);
}

let gradle = fs.readFileSync(file, 'utf8');
if (gradle.includes('signingConfigs')) {
  console.log('Firma Android già configurata in ' + file);
  process.exit(0);
}

const signingBlock = `    signingConfigs {
        create("release") {
            storeFile = file(System.getenv("ANDROID_KEYSTORE_PATH"))
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
        }
    }
`;

const androidOpen = /^android \{\n/m.exec(gradle);
if (!androidOpen) {
  console.error('Blocco "android {" non trovato in ' + file);
  process.exit(1);
}
const insertAt = androidOpen.index + androidOpen[0].length;
gradle = gradle.slice(0, insertAt) + signingBlock + gradle.slice(insertAt);

const releaseBlock = /^([ \t]*)getByName\("release"\) \{\n/m.exec(gradle);
if (!releaseBlock) {
  console.error('Blocco buildTypes "release" non trovato in ' + file);
  process.exit(1);
}
const indent = releaseBlock[1];
const releaseAt = releaseBlock.index + releaseBlock[0].length;
gradle = gradle.slice(0, releaseAt) + `${indent}    signingConfig = signingConfigs.getByName("release")\n` + gradle.slice(releaseAt);

fs.writeFileSync(file, gradle);
console.log('Firma Android di rilascio aggiunta a ' + file);
