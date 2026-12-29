import { register } from "../app/errors";

/** For the file list and the editor. What means the same everywhere is in `web/app/messages.ts`. */
register("file",{
    offline:"다시 연결되면 이어서 하세요.",
    busy:"다른 프로그램이 이 파일을 열고 있어 저장하지 않았습니다. 그 프로그램에서 파일을 닫은 뒤 다시 저장하세요.",
    changing:"다른 프로그램이 이 파일을 계속 바꾸고 있습니다. 잠시 뒤 다시 시도하세요.",
    "unknown-checkout":{text:"이 파일이 있는 폴더는 더 이상 프로젝트에 없어 저장할 수 없습니다. 필요한 내용은 복사해 두세요.",next:{label:"저장소 열기",panel:"repositories"}},
    "file-unreadable":"읽을 권한이 없습니다. 이 파일이나 폴더의 권한을 확인하세요.",
    "folder-readonly":"이 파일이 있는 폴더에 쓸 수 없어 저장하지 않았습니다. 폴더의 권한을 바꾼 뒤 다시 저장하세요.",
});
