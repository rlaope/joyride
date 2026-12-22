<img src="docs/brand/peek.png" align="right" width="78" alt="커서 뒤에서 고개를 내민 오게짱">

# OGDive

ChatGPT에 할 일을 말하면 화면을 보고 직접 클릭하거나 입력합니다. 오게짱 커서로 어디를 누르는지 확인할 수 있습니다.

[14초 시연 영상](https://rlaope.github.io/ogdive/brand/ogdive-peek.mp4) · [공식 사이트](https://rlaope.github.io/ogdive/) · [English](README.md)

**Skydive를 사용할 수 있는 ChatGPT 계정**이 필요합니다.

| 제어할 화면 | 준비물 | 바로 가기 |
| --- | --- | --- |
| Mac | 디스플레이 한 대 | [계산기 실행해 보기](#mac) |
| iPhone | Mac과 USB로 연결한 iPhone 또는 시뮬레이터 | [iPhone 연결](#iphone) |
| Android | Android 13 이상 ARM64 기기 | [앱 설치](#android) |

## Mac

<details>
<summary><strong>처음 한 번만 · 실행 도구와 영어 음성 모델 설치</strong></summary>

Xcode, Node.js 24 이상, [AVFoundation과 H.264를 지원하는 FFmpeg](ios/README.md#requirements)를 준비하세요. 터미널에서 아래 명령을 실행합니다. 이미 저장소를 받았다면 해당 폴더에서 `npm ci` 줄부터 시작하세요.

```sh
git clone https://github.com/rlaope/ogdive.git
cd ogdive
npm ci --prefix ios/host
brew install whisper.cpp
ios/host/setup-voice.sh
```

[로그인](ios/README.md#sign-in)이 필요하면 `node ios/host/src/cli.mjs login`을 실행하세요.

**시스템 설정 → 개인정보 보호 및 보안**에서 터미널에 화면 기록, 손쉬운 사용, 마이크 권한을 허용하세요. 재실행 안내가 뜨면 터미널을 다시 여세요.

영상이 멈추면 [실행 파일에서 FFmpeg 경로를 지정하는 방법](ios/README.md#english-dictation)을 확인하세요.

</details>

1. **계산기**를 열고 민감한 창은 닫으세요. Finder에서 **OGDive.command**를 더블클릭하고 **This Mac**을 선택합니다.
2. **Listening…** 표시가 뜨면 “Use Calculator to add seventeen and twenty-five.”라고 말하세요.
3. 받아쓴 문장을 확인하고 **Start on Mac**을 누르세요. 이때부터 화면 전체가 OpenAI에 공유되고 마우스와 키보드 제어가 시작됩니다.
4. 계산기에 **42**가 표시되면 **Esc**로 종료하세요. [실제 실행 화면](docs/brand/mac-calculator.png)

한 번 실행할 때 영어 명령 하나를 받습니다. 음성은 Mac에서 텍스트로 변환합니다. [음성 설정](ios/README.md#english-dictation) · [권한과 제약](ios/README.md#mac-desktop)

<details>
<summary>마이크 없이 터미널에서 실행하기</summary>

음성 모델 설치와 마이크 권한은 생략할 수 있습니다. 계산기를 열고 저장소 폴더에서 실행하세요.

```sh
node ios/host/src/cli.mjs --mac --task "Use Calculator to add 17 and 25."
```

명령을 확인하고 **Start on Mac**을 누르세요. **Esc** 또는 **Ctrl-C**로 종료합니다.

</details>

## iPhone

Mac에서 WebDriverAgent를 통해 탭과 스와이프를 보냅니다.

- **시뮬레이터** · [WebDriverAgent 설정](ios/README.md#simulator-quick-start)을 마치고 iPhone 시뮬레이터 한 대를 켜세요. 위의 음성 설정을 마쳤다면 **OGDive.command → iPhone Simulator**를 선택하세요.
- **실제 iPhone** · [Xcode와 USB로 연결](ios/README.md#real-iphone)하거나 [SideStore로 에이전트를 설치](ios/INSTALL.md)하세요.

“Open Settings and turn on Dark Mode.”라고 말하고 **Start on iPhone**을 누르세요. 터미널에 문자로 입력한 작업은 즉시 시작됩니다. 두 방식 모두 iPhone 화면이 OpenAI에 공유됩니다. **Stop** 또는 **Ctrl-C**로 종료하세요.

[시연 영상 보기](https://rlaope.github.io/ogdive/ios/) · 실제 시뮬레이터 녹화를 짧게 편집하고 내레이션과 커서를 추가했습니다.

## Android

1. [APK를 빌드하고 설치](DEVELOPMENT.md#android-build)하세요. 파란 점을 끌어 포장을 열고 ChatGPT에 로그인합니다.
2. **Enable app access**를 누르고 접근성 설정에서 **OGDive Controls** 또는 **OGDive Controls (Dev)** 항목을 켜세요. 갤럭시에서는 **설치된 앱**에 있습니다.
3. **Start**를 누르면 화면과 마이크 소리가 OpenAI에 공유됩니다. **Listening**이 뜨면 할 일을 말하세요.
4. 앱으로 돌아와 **Stop**을 누르세요. 10분이 지나면 자동으로 종료됩니다.

[Android 설치 안내](https://rlaope.github.io/ogdive/android/) · [접근성 설정 화면](docs/controls.jpg)

<details>
<summary>빠른 설정과 홈 화면 위젯에서 실행하기</summary>

- **빠른 설정** · **••• → Add to Quick Settings**를 선택하고 타일을 추가하세요. 타일을 누르면 시작되고 **Active** 상태에서 다시 누르면 종료됩니다.
- **[홈 화면 위젯](docs/widget.png)** · **••• → Add Widget to Home**을 선택하고 Joy를 누르세요. 세션이 끝나면 Joy가 위젯에 다시 나타납니다.

</details>

---

[개발과 테스트](DEVELOPMENT.md) · [MIT 라이선스](LICENSE) · [오게짱 그림 건호, Sionic AI](https://og-sticker2-cwut.2rami.dev/)

OGDive는 [fun.inc의 Joyride](https://github.com/fundotinc/joyride)를 포크한 [rlaope](https://github.com/rlaope)의 실험 프로젝트입니다. OpenAI와 독립적으로 운영됩니다.
