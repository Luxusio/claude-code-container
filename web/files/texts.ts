import { register } from "../app/errors";

/** For the file list and the editor. What means the same everywhere is in `web/app/messages.ts`. */
const fileTexts = register("file",{
    offline:"다시 연결되면 이어서 하세요.",
    busy:"다른 프로그램이 이 파일이나 폴더를 사용하고 있습니다. 그 프로그램에서 닫은 뒤 다시 시도하세요.",
    changing:"다른 프로그램이 이 파일을 계속 바꾸고 있습니다. 잠시 뒤 다시 시도하세요.",
    "unknown-checkout":{text:"이 폴더는 더 이상 프로젝트에 연결되어 있지 않습니다. 다시 쓰려면 저장소에서 연결하세요.",next:{label:"저장소 열기",panel:"repositories"}},
    "file-binary":({encoding}: Record<string,unknown>) => encoding
        ? "UTF-8이 아닌 방식(예: EUC-KR)으로 저장된 파일입니다. 이 파일을 쓰던 프로그램에서 UTF-8로 저장한 뒤 여세요."
        : "글자만 있는 파일만 여기서 편집할 수 있습니다. 문서, 표, 사진은 그 파일을 만든 프로그램에서 여세요.",
    "file-unreadable":"읽을 권한이 없습니다. 이 파일이나 폴더의 권한을 확인하세요.",
    "folder-readonly":"이 파일이 있는 폴더에 쓸 수 없어 저장하지 않았습니다. 폴더의 권한을 바꾼 뒤 다시 저장하세요.",
});
register("fileWrite",{...fileTexts,
    busy:"다른 프로그램이 이 파일을 열고 있어 저장하지 않았습니다. 그 프로그램에서 파일을 닫은 뒤 다시 저장하세요.",
    "file-binary":"텍스트로 저장할 수 없는 문자가 들어 있어 저장하지 않았습니다. 해당 문자를 지운 뒤 다시 저장하세요.",
});
