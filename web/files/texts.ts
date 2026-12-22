import { register } from "../app/errors";

/** For the file list and the editor. What means the same everywhere is in `web/app/messages.ts`. */
register("file",{
    offline:"다시 연결되면 이어서 할 수 있습니다.",
    "file-unreadable":"읽을 권한이 없습니다. 이 파일이나 폴더의 권한을 확인하세요.",
    "folder-readonly":"이 파일이 있는 폴더에 쓸 수 없어 저장하지 않았습니다. 폴더의 권한을 바꾼 뒤 다시 저장하세요.",
});
