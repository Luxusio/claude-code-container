import { register } from "../app/errors";

/** What the user can do when a device cannot be lent. */
export const texts = register("borrow",{
    "in-use":"지금 AI가 쓰고 있습니다. 먼저 돌려받으세요.",
    "browser-missing":"이 컴퓨터에서 크롬이나 엣지를 찾지 못했습니다. 크롬을 설치한 뒤 다시 누르세요.",
    "no-display":"이 컴퓨터에는 창을 띄울 화면이 없습니다. 화면이 있는 컴퓨터의 CCC에서 추가하세요.",
    "android-missing":"안드로이드 스튜디오를 설치하고, 한 번 열어 첫 설정까지 마치세요. CCC는 다시 켜지 않아도 됩니다.",
    "android-image-missing":"안드로이드 스튜디오의 Virtual Device Manager에서 가상 기기를 하나 만들어 두세요. 그 뒤에는 CCC가 알아서 찾습니다.",
    "android-acceleration":"이 컴퓨터의 가상화 기능을 켜세요. 윈도우에서는 ‘Windows 기능 켜기/끄기’의 ‘Windows 하이퍼바이저 플랫폼’입니다.",
    "phone-missing":"연결된 휴대폰을 찾지 못했습니다. 케이블을 꽂고, 휴대폰의 개발자 옵션에서 ‘USB 디버깅’을 켠 뒤 다시 누르세요.",
    "phone-known":"연결된 휴대폰은 이미 목록에 있습니다. 다른 휴대폰을 추가하려면 그 휴대폰을 케이블로 연결하세요.",
    "phone-busy":"다른 프로그램이 휴대폰을 쓰고 있습니다. 안드로이드 스튜디오를 닫고 케이블을 뺐다 꽂은 뒤 다시 누르세요.",
    "phone-refused":"휴대폰에서 허용하지 않았습니다. 다시 누른 뒤, 휴대폰 화면의 ‘USB 디버깅을 허용하시겠습니까?’에서 ‘허용’을 누르세요.",
    "phone-old":"안드로이드 11 이상인 휴대폰만 빌려줄 수 있습니다.",
    "window-open":"브라우저 창이 아직 열려 있습니다. 그 창을 직접 닫은 뒤 다시 누르세요.",
});
