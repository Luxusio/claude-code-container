# Slack 플러그인

`plugins/slack`에 있고 CCC와 함께 설치된다. **계정 및 설정 → 플러그인 → 플러그인 추가 → CCC 제공**에서 켠다. 다른 플러그인과 같은 규격과 권한을 쓰며 특별한 길은 없다. 실제 Slack으로는 아직 시험하지 않았다. 문서대로 답하는 대역(`src/__tests__/helpers/slack.ts`)으로만 확인했다.

## 연결

1. 에이전트에게 Slack 연결을 부탁하면 `slack-setup` 스킬이 앱을 만드는 링크를 준다. 권한이 미리 채워져 있다.
2. 사용자는 앱을 만들고 설치한 뒤 봇 토큰(`xoxb-`)을 플러그인 설정에 넣는다. 토큰은 대화에 넣지 않는다.
3. 쓰고 읽을 채널에서 `/invite @CCC`를 입력한다.

| 권한 | 쓰는 곳 |
| --- | --- |
| `chat:write` | 알림, 답글, DM |
| `channels:read`, `groups:read` | 채널 이름 찾기 |
| `channels:history`, `groups:history` | 새 글과 스레드 읽기, 보낸 글이 도착했는지 확인하기 |
| `users:read` | DM을 받을 사람 찾기 |

회사가 앱 승인을 켜 두었으면 관리자의 승인이 필요하다. Slack이 [Marketplace에 없는 배포용 앱](https://docs.slack.dev/reference/methods/conversations.history)의 읽기를 1분에 한 번으로 제한하므로, CCC 공용 앱을 두지 않고 회사가 자기 앱을 만든다.

## 자동화에 더하는 것

| ID | 하는 일 |
| --- | --- |
| `slack/message` | 채널에 새 글이 올라오면 시작. 글쓴이의 ID를 반드시 정한다. 모두면 `*` |
| `slack/send` | 채널이나 DM으로 보내기 |
| `slack/reply` | 스레드에 답글. 같은 봇이 다른 실행에서 이미 답했으면 건너뛴다 |
| `slack/thread` | 스레드 읽기 |

에이전트의 도구(`slack_status`, `slack_channels`, `slack_people`, `slack_history`, `slack_thread`)는 읽기만 한다. 남이 쓴 글을 읽은 에이전트가 스스로 밖으로 보내지 못하게, 보내기는 사용자가 만든 자동화의 단계로만 한다.

## 지키는 것

- **새 글은 10초마다 읽는다.** Socket Mode 대신이다. 토큰이 하나 줄고, CCC가 꺼져 있던 동안의 글도 이어서 읽고, 여러 컴퓨터가 같은 앱을 써도 글이 한쪽으로만 가지 않는다. 채널이 많으면 Slack의 한도에 맞춰 느려진다.
- **어디까지 읽었는지는 파일에 남는다.** 처음 켜면 그 뒤의 글부터, CCC를 다시 켜면 마지막 글 다음부터 읽는다. 자동화를 끄면 지운다. 한 시간이 지난 글은 시작하지 않고 개수만 알린다. 그 채널의 스레드 안에 달린 글은 보지 않는다.
- **보냈는지 모르면 다시 보내지 않는다.** 보낼 때 요청 번호를 메시지의 [metadata](https://docs.slack.dev/messaging/message-metadata)에 넣고, 답을 잃으면 채널을 읽어 그 번호를 찾는다. 끝까지 읽고 없을 때만 보내지 않은 것으로 본다. DM은 읽을 권한이 없으므로 사용자에게 묻는다. metadata에는 무작위 번호만 있다. 같은 Slack의 다른 앱도 읽을 수 있기 때문이다.
- **보내는 글의 `&`, `<`, `>`를 바꾼다.** `@channel` 호출이나 다른 곳으로 가는 링크를 숨길 수 없다. Slack의 `*굵게*`는 그대로 된다.
- 봇이 쓴 글로는 시작하지 않는다.
- 두 컴퓨터가 같은 순간에 답하면 답글이 둘 달릴 수 있다. 먼저 읽고 쓰는 사이를 Slack이 막아 주지 않는다.

## 시험

`plugin-slack.test.ts`, 화면에서 추가하기는 `scripts/real-tests/plugin-shipped.mjs`, 그리고 시작부터 답글까지 이어지는 `automation-plugin.test.ts`의 마지막 시험.
