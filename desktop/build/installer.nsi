; The installer for Windows, made by build.mjs. It needs no administrator: everything belongs to the user who runs it.
;   CCC-Setup-<version>-<arch>.exe [/S]   installs, or updates what is there
;   uninstall.exe [/S]                    leaves with code 2 and changes nothing if sessions run and nobody can be asked
; %LOCALAPPDATA%\Programs\ccc is the folder of the `ccc` command (scripts/install.js), so the app has another one.
!define ROOT "$LOCALAPPDATA\CCC"
!define APP "${ROOT}\app"
; test/installer.mjs has another one, so that it never meets a CCC that the user installed.
!ifndef ID
!define ID "com.github.luxusio.ccc"
!endif
!define ENTRY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
!define LINK "$SMPROGRAMS\CCC.lnk"

Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "CCC"
OutFile "${TO}"
InstallDir "${APP}"
BrandingText "CCC ${VERSION}"
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${NUMBERS}"
VIAddVersionKey "ProductName" "CCC"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "CCC Setup"
VIAddVersionKey "CompanyName" "Luxusio"
VIAddVersionKey "LegalCopyright" "MIT License"

!include MUI2.nsh
!include LogicLib.nsh
!include WinVer.nsh
!include x64.nsh
!include Win\COM.nsh
!include Win\Propkey.nsh

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${__FILEDIR__}\installer.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${__FILEDIR__}\installer.bmp"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "$(welcome)"
!define MUI_FINISHPAGE_TEXT "$(installed)"
!define MUI_FINISHPAGE_RUN "${APP}\CCC.exe"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(leaves)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"
!insertmacro MUI_LANGUAGE "English"
; The usual font of the Korean dialogs is a bitmap font.
SetFont /LANG=${LANG_KOREAN} "Malgun Gothic" 9

LangString welcome ${LANG_KOREAN} "CCC ${VERSION} 버전을 설치합니다. 관리자 권한은 필요하지 않습니다.$\r$\n$\r$\n이미 설치되어 있으면 이 버전으로 바꿉니다. 프로젝트, 대화, 설정은 그대로 둡니다.$\r$\n$\r$\n계속하려면 [설치]를 누르세요."
LangString welcome ${LANG_ENGLISH} "This installs CCC ${VERSION}. It needs no administrator rights.$\r$\n$\r$\nA version that is already installed is replaced. Projects, conversations and settings stay.$\r$\n$\r$\nClick Install to continue."
LangString installed ${LANG_KOREAN} "시작 메뉴에서 CCC를 열 수 있습니다."
LangString installed ${LANG_ENGLISH} "CCC is in the Start menu."
LangString leaves ${LANG_KOREAN} "CCC를 이 컴퓨터에서 제거합니다. 프로젝트 파일은 지우지 않습니다. 대화 기록, 계정, 설정이 있는 %USERPROFILE%\.ccc 폴더와 Docker에 있는 ccc 컨테이너, 이미지, 볼륨도 남습니다."
LangString leaves ${LANG_ENGLISH} "This removes CCC. Project files are not deleted. Conversations, accounts and settings in %USERPROFILE%\.ccc stay, and so do the ccc containers, images and volumes in Docker."
LangString system ${LANG_KOREAN} "CCC에는 64비트 Windows 10 이상이 필요합니다."
LangString system ${LANG_ENGLISH} "CCC needs 64-bit Windows 10 or later."
LangString twice ${LANG_KOREAN} "CCC 설치 프로그램이 이미 실행 중입니다."
LangString twice ${LANG_ENGLISH} "The CCC installer is already running."
LangString open ${LANG_KOREAN} "CCC가 아직 실행 중입니다. CCC 창의 질문에 답하거나 CCC를 종료한 뒤 다시 시도하세요."
LangString open ${LANG_ENGLISH} "CCC is still running. Answer the question in its window or close it, then try again."
LangString files ${LANG_KOREAN} "CCC 파일을 저장하지 못했습니다. 디스크 공간을 확인한 뒤 다시 설치하세요. 이전 버전은 그대로입니다."
LangString files ${LANG_ENGLISH} "The files of CCC could not be saved. Check the free disk space and install again. The previous version is unchanged."
LangString held ${LANG_KOREAN} "다른 프로그램이 CCC 폴더를 사용하고 있습니다. ${APP} 폴더를 연 창을 닫고 다시 시도하세요."
LangString held ${LANG_ENGLISH} "Another program is using the CCC folder. Close the windows that show ${APP} and try again."
LangString busy ${LANG_KOREAN} "CCC의 일부 프로그램이 아직 실행 중이라 제거하지 않았습니다. PC를 다시 시작한 뒤 제거하세요."
LangString busy ${LANG_ENGLISH} "CCC was not removed because some of its programs still run. Restart the computer and remove it then."

!macro functions un
; Leaves only if CCC.exe has ended or is not there. Windows opens a program for writing only if it does not run.
Function ${un}closeApp
    StrCpy $1 0
    ${Do}
        ${IfNot} ${FileExists} "${APP}\CCC.exe"
            ${ExitDo}
        ${EndIf}
        ClearErrors
        FileOpen $0 "${APP}\CCC.exe" a
        ${IfNot} ${Errors}
            FileClose $0
            ${ExitDo}
        ${EndIf}
        ${If} $1 = 0
            ExecWait '"${APP}\CCC.exe" --quit'
        ${EndIf}
        IntOp $1 $1 + 1
        ${If} $1 > 120
            MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(open)" /SD IDCANCEL IDRETRY again
            RMDir /r "${ROOT}\app.new"
            SetErrorLevel 2
            Quit
            again:
            StrCpy $1 0
        ${EndIf}
        Sleep 250
    ${Loop}
FunctionEnd
Function ${un}alone
    System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\${ID}.setup") p .r0 ?e'
    Pop $0
    ${If} $0 = 183
        MessageBox MB_OK|MB_ICONEXCLAMATION "$(twice)" /SD IDOK
        SetErrorLevel 2
        Quit
    ${EndIf}
FunctionEnd
!macroend
!insertmacro functions ""
!insertmacro functions "un."

Function .onInit
    ${IfNot} ${AtLeastWin10}
    ${OrIfNot} ${RunningX64}
        MessageBox MB_OK|MB_ICONSTOP "$(system)" /SD IDOK
        SetErrorLevel 2
        Quit
    ${EndIf}
    Call alone
FunctionEnd
Function un.onInit
    Call un.alone
FunctionEnd

; Windows shows notices only for a program whose shortcut carries the same ID as the program itself, see src/main.ts.
Function shortcut
    SetOutPath "$PROFILE"
    CreateShortcut "${LINK}" "${APP}\CCC.exe"
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
        ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
        ${If} $1 P<> 0
            ${IPersistFile::Load} $1 '("${LINK}",${STGM_READWRITE})'
            ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
            ${If} $2 P<> 0
                System::Call 'oleaut32::SysAllocString(w "${ID}") p .r3'
                System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r4'
                System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_BSTR},,&i4 $3)p.r5'
                ${IPropertyStore::SetValue} $2 '($4,$5)'
                ${IPropertyStore::Commit} $2 ""
                System::Call 'oleaut32::SysFreeString(p r3)'
                System::Free $4
                System::Free $5
                ${IUnknown::Release} $2 ""
            ${EndIf}
            ${IPersistFile::Save} $1 '("${LINK}",1)'
            ${IUnknown::Release} $1 ""
        ${EndIf}
        ${IUnknown::Release} $0 ""
    ${EndIf}
FunctionEnd

Section
    SetShellVarContext current
    ; The new version lies complete beside the old one before that is touched. A setup that is cancelled or fails changes nothing.
    RMDir /r "${ROOT}\app.new"
    RMDir /r "${ROOT}\app.old"
    ClearErrors
    SetOutPath "${ROOT}\app.new"
    SetOverwrite try
    File /r "${FILES}\*"
    WriteUninstaller "${ROOT}\app.new\uninstall.exe"
    ${If} ${Errors}
        SetOutPath "${ROOT}"
        RMDir /r "${ROOT}\app.new"
        MessageBox MB_OK|MB_ICONSTOP "$(files)" /SD IDOK
        SetErrorLevel 2
        Quit
    ${EndIf}
    SetOutPath "${ROOT}"
    Call closeApp
    ; The folder may be open somewhere, and a virus scanner may still read the new files.
    StrCpy $1 0
    ${Do}
        ClearErrors
        ${If} ${FileExists} "${APP}\*.*"
            Rename "${APP}" "${ROOT}\app.old"
        ${EndIf}
        ${IfNot} ${Errors}
            Rename "${ROOT}\app.new" "${APP}"
            ${IfNot} ${Errors}
                ${ExitDo}
            ${EndIf}
            Rename "${ROOT}\app.old" "${APP}"
        ${EndIf}
        IntOp $1 $1 + 1
        ${If} $1 > 40
            MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(held)" /SD IDCANCEL IDRETRY more
            RMDir /r "${ROOT}\app.new"
            SetErrorLevel 2
            Quit
            more:
            StrCpy $1 0
        ${EndIf}
        Sleep 250
    ${Loop}
    RMDir /r "${ROOT}\app.old"

    Call shortcut
    WriteRegStr HKCU "${ENTRY}" "DisplayName" "CCC"
    WriteRegStr HKCU "${ENTRY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${ENTRY}" "Publisher" "Luxusio"
    WriteRegStr HKCU "${ENTRY}" "DisplayIcon" "${APP}\CCC.exe"
    WriteRegStr HKCU "${ENTRY}" "InstallLocation" "${APP}"
    WriteRegStr HKCU "${ENTRY}" "URLInfoAbout" "https://github.com/Luxusio/claude-code-container"
    WriteRegStr HKCU "${ENTRY}" "UninstallString" '"${APP}\uninstall.exe"'
    WriteRegStr HKCU "${ENTRY}" "QuietUninstallString" '"${APP}\uninstall.exe" /S'
    WriteRegDWORD HKCU "${ENTRY}" "EstimatedSize" ${SIZE}
    WriteRegDWORD HKCU "${ENTRY}" "NoModify" 1
    WriteRegDWORD HKCU "${ENTRY}" "NoRepair" 1
    ; Copies the programs that run beside the app and starts them once. Windows examines new programs then, while the user expects to wait. If it fails, the app does it itself.
    ExecWait '"${APP}\CCC.exe" --prepare'
SectionEnd

Section Uninstall
    SetShellVarContext current
    SetOutPath "$TEMP"
    Call un.closeApp
    ; Server and terminals run from ${ROOT}\runtime and may go on without the app. The app knows how to end them, see src/removal.ts.
    ${If} ${FileExists} "${APP}\CCC.exe"
        StrCpy $1 ""
        ${If} ${Silent}
            StrCpy $1 " --silent"
        ${EndIf}
        ClearErrors
        ExecWait '"${APP}\CCC.exe" --remove$1' $0
        ${If} ${Errors}
            StrCpy $0 1
        ${EndIf}
        ${If} $0 <> 0
            ${If} $0 <> 2
                MessageBox MB_OK|MB_ICONEXCLAMATION "$(busy)" /SD IDOK
            ${EndIf}
            SetErrorLevel 2
            Quit
        ${EndIf}
    ${EndIf}
    RMDir /r "${ROOT}\runtime"
    RMDir /r "${ROOT}\app.new"
    RMDir /r "${ROOT}\app.old"
    RMDir /r "${APP}"
    RMDir "${ROOT}"
    ; Position of the window, cache and log of the app. The data of the user is in ~/.ccc.
    RMDir /r "$APPDATA\CCC"
    Delete "${LINK}"
    DeleteRegKey HKCU "${ENTRY}"
SectionEnd
