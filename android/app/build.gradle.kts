import javax.inject.Inject

plugins {
  alias(libs.plugins.android.application)
}

// With -PstudioUrl=http://localhost:8080 the app opens a running `trunk serve`
// (reached through `adb reverse tcp:8080 tcp:8080`) instead of the build it
// bundles, and skips building one.
val studioUrl = providers.gradleProperty("studioUrl")

// The release workflow (.github/workflows/android-release.yml) sets the
// version and hands over the Play upload key. Without them a build is 1 (1.0)
// and its release unsigned.
fun env(name: String) = providers.environmentVariable(name)
val keystore = env("ANDROID_KEYSTORE_FILE")

android {
  namespace = "com.nrayamajhee.studio"
  compileSdk = 36

  defaultConfig {
    applicationId = "com.nrayamajhee.studio"
    minSdk = 29
    targetSdk = 36
    versionCode = env("APP_VERSION_CODE").orNull?.toInt() ?: 1
    versionName = env("APP_VERSION_NAME").orNull ?: "1.0"
    buildConfigField("String", "STUDIO_URL", "\"${studioUrl.getOrElse("")}\"")
  }

  signingConfigs {
    if (keystore.isPresent) {
      create("upload") {
        storeFile = file(keystore.get())
        storePassword = env("ANDROID_KEYSTORE_PASSWORD").get()
        keyAlias = env("ANDROID_KEY_ALIAS").get()
        keyPassword = env("ANDROID_KEY_PASSWORD").get()
      }
    }
  }

  buildTypes {
    release {
      signingConfig = signingConfigs.findByName("upload")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }

  buildFeatures {
    buildConfig = true
  }
}

dependencies {
  implementation(libs.androidx.activity)
  implementation(libs.androidx.core.ktx)
  implementation(libs.androidx.webkit)
}

/** Builds web-rust with Trunk into `<outputDir>/web-rust`, the APK's `assets/web-rust`. */
abstract class TrunkBuild : DefaultTask() {
  @get:InputFiles
  @get:PathSensitive(PathSensitivity.RELATIVE)
  abstract val sources: ConfigurableFileCollection

  @get:Internal
  abstract val webRust: DirectoryProperty

  @get:OutputDirectory
  abstract val outputDir: DirectoryProperty

  @get:Inject
  abstract val exec: ExecOperations

  @TaskAction
  fun build() {
    // Android Studio starts Gradle without the shell's PATH, so look in
    // Cargo's own bin folder first, for trunk and the cargo its hooks run.
    val cargoHome = System.getenv("CARGO_HOME") ?: "${System.getProperty("user.home")}/.cargo"
    val cargoBin = File(cargoHome, "bin")
    val trunk = File(cargoBin, "trunk").takeIf { it.canExecute() }?.path ?: "trunk"
    exec.exec {
      workingDir = webRust.get().asFile
      environment("PATH", "$cargoBin${File.pathSeparator}${System.getenv("PATH")}")
      commandLine(trunk, "build", "--release", "--dist", outputDir.get().dir("web-rust").asFile.path)
    }
  }
}

val repo = rootProject.layout.projectDirectory.dir("..")

androidComponents {
  onVariants { variant ->
    if (studioUrl.isPresent) return@onVariants
    val build = tasks.register<TrunkBuild>("buildWebRust${variant.name.replaceFirstChar(Char::uppercase)}") {
      webRust.set(repo.dir("web-rust"))
      // What Trunk.toml watches, and Trunk.toml.
      sources.from(
        repo.dir("web-rust").asFileTree.matching { exclude("dist/**", "target/**") },
        repo.dir("sound-engine").asFileTree.matching { exclude("target/**") },
        repo.dir("docs"),
        repo.dir("web-react/public/docs"),
        repo.file("web-react/public/screenshot.png"),
        repo.file("README.md"),
        repo.file("Cargo.toml"),
        repo.file("Cargo.lock"),
      )
    }
    variant.sources.assets?.addGeneratedSourceDirectory(build, TrunkBuild::outputDir)
  }
}
