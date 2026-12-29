import { register } from "../app/errors";

/** What the user can do when a device cannot be lent. */
export const texts = register("borrow",{
    "in-use":"지금 AI가 쓰고 있습니다. 먼저 돌려받으세요.",
    "browser-missing":"이 컴퓨터에서 크롬이나 엣지를 찾지 못했습니다. 크롬을 설치한 뒤 다시 누르세요.",
    "browser-start":"브라우저가 켜지지 못했습니다. 압축만 푼 크롬이나 크로미움이라면 설치 파일이나 패키지로 설치한 뒤 다시 누르세요.",
    "browser-name-taken":"이미 있는 이름입니다. 다른 이름을 쓰세요.",
    "no-display":"이 컴퓨터에는 창을 띄울 화면이 없습니다. 화면이 있는 컴퓨터의 CCC에서 추가하세요.",
    "android-missing":"안드로이드 스튜디오를 설치하고, 한 번 열어 첫 설정까지 마치세요. CCC는 다시 켜지 않아도 됩니다.",
    "android-image-missing":"안드로이드 스튜디오의 Virtual Device Manager에서 가상 기기를 하나 만들어 두세요. 그 뒤에는 CCC가 알아서 찾습니다.",
    "android-acceleration":"이 컴퓨터의 가상화 기능을 켜세요. 윈도우에서는 ‘Windows 기능 켜기/끄기’의 ‘Windows 하이퍼바이저 플랫폼’입니다.",
    "phone-missing":"연결된 휴대폰을 찾지 못했습니다. 케이블과 ‘USB 디버깅’을 확인한 뒤 ‘추가’를 다시 누르세요. 충전만 되는 케이블로는 연결되지 않습니다.",
    "phone-barred":"휴대폰에 연결할 수 없습니다. 케이블과 ‘USB 디버깅’을 확인하고 안드로이드 스튜디오를 닫은 뒤 ‘추가’를 누르세요. 계속 안 되면 윈도우에서는 휴대폰 제조사의 USB 드라이버를, 리눅스에서는 android-sdk-platform-tools-common 패키지를 설치하세요.",
    "phone-known":"연결된 휴대폰은 이미 목록에 있습니다. 다른 휴대폰을 추가하려면 그 휴대폰을 케이블로 연결하세요.",
    "phone-busy":"다른 프로그램이 휴대폰을 쓰고 있습니다. 안드로이드 스튜디오를 닫고 케이블을 뺐다 꽂은 뒤 다시 누르세요.",
    "phone-refused":"휴대폰에서 허용하지 않았습니다. 다시 누른 뒤, 휴대폰 화면의 ‘USB 디버깅을 허용하시겠습니까?’에서 ‘허용’을 누르세요.",
    "phone-unsupported":"휴대폰과 연결하는 데 필요한 파일이 CCC에 빠져 있습니다. CCC를 다시 설치한 뒤 ‘추가’를 누르세요.",
    "phone-old":"이 휴대폰의 안드로이드는 너무 오래되었습니다. 안드로이드 11 이상인 휴대폰을 연결하세요.",
    "windows-missing":"윈도우 11 24H2 이상에서 쓸 수 있고, Home 에디션에서는 쓸 수 없습니다. ‘Windows 기능 켜기/끄기’에서 ‘Windows 샌드박스’를 켜고 컴퓨터를 다시 시작한 뒤, 시작 메뉴에서 ‘Windows 샌드박스’를 한 번 여세요.",
    "window-open":"브라우저 창이 아직 열려 있습니다. 그 창을 직접 닫은 뒤 다시 누르세요.",
});
