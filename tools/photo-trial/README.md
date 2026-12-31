# 고양이 사진 AI 시험 (10장)

AI가 우리 고양이를 알아보는지 직접 채점해 보는 화면이에요. 이 PC의 브라우저에서만 열려요.
사진, 메모, 질문은 이 PC 밖으로 나가지 않아요. `photo-trial/score.json`에는 **개수, 걸린 시간, 모델 이름**만 남아요.
`ungraded`는 채점이 안 끝난 사진과 질문의 수예요. 둘 다 0이어야 끝난 결과예요.

## 준비

- AI 컨테이너(`photo-ai`)를 켜요. 저장소 폴더에서:

  ```sh
  docker compose up -d photo-ai
  ```

  **`photo-ai`를 빼고 `docker compose up -d` 만 하지 마세요.** 통화 서버(`server`)가 다시 만들어져서 진행 중인 통화가 끊겨요.
- 모델을 이미 받아 둔 상태여야 해요.
  AI 컨테이너는 인터넷에 연결되지 않아서 스스로 모델을 받지 못해요. 모델은 따로 `cobrowse-photo-models` 볼륨에 받아 둬요.
- 저장소 폴더에서 `photo-trial` 폴더를 만들고 사진 10장을 넣어요. 따로 찍은 것, 둘이 같이 나온 것, 어두운 것을 섞어 주세요.
  JPG, PNG, WebP만 돼요. 아이폰의 HEIC 사진은 JPG로 저장해서 넣어 주세요.
  이 폴더는 git과 Docker 이미지에 들어가지 않아요.

## 실행

저장소 폴더에서 그대로 붙여 넣어요.

```bash
mkdir -p photo-trial
docker network create photo-trial
docker run --rm -it --init --name photo-trial --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:8790:8790 --network photo-trial --network cobrowse-photo-ai \
  -v "$PWD/tools/photo-trial:/w/tools/photo-trial:ro" \
  -v "$PWD/server/photos:/w/server/photos:ro" \
  -v "$PWD/server/package.json:/w/server/package.json:ro" \
  -v "$PWD/photo-trial:/w/photo-trial" \
  -e PHOTO_MODEL \
  node:20-bookworm-slim node /w/tools/photo-trial/run.js
```

브라우저에서 <http://127.0.0.1:8790> 을 열어요. 끝내려면 터미널에서 Ctrl+C를 눌러요. 그다음 시험용 네트워크를 지워요.

```sh
docker network rm photo-trial
```

다시 실행할 때 "network with name photo-trial already exists"가 나오면 그대로 두고 넘어가면 돼요.

- 컨테이너는 화면을 열 수 있게 시험용 네트워크(`photo-trial`)에, AI를 부를 수 있게 `cobrowse-photo-ai` 네트워크에 붙어요.
  다른 컨테이너가 같이 쓰는 기본 네트워크에는 붙이지 않아요.
  `.env`나 `data/`는 컨테이너에 넣지 않아요.
- 다른 모델로 재려면 위 명령의 `-e PHOTO_MODEL` 을 `-e PHOTO_MODEL=qwen3-vl:4b-instruct` 로 바꿔서 실행해요.
  이 시험은 `.env` 파일을 읽지 않아서, `.env`에 적은 이름은 쓰이지 않아요. 실제로 쓴 모델은 `score.json`의 `model`에서 확인해요.

## 대표 사진

AI가 이름을 자주 틀리면, 고양이 칸의 "대표 사진"에 사진을 한 장씩 넣어요. 안 넣은 고양이가 있어도 돼요.
AI에게는 앞에서부터 네 마리 것까지만 보내요. 그보다 많으면 한 번에 다 담지 못해요.

- 그 고양이 **혼자** 나온 사진
- **밝은** 곳에서 찍은 사진
- **몸 전체**가 보이는 사진
- 시험하는 사진 10장에는 **없는** 사진 (같은 사진을 쓰면 점수가 실제보다 좋게 나와요)

사진은 긴 쪽 448픽셀로 줄여서 이 브라우저에만 저장하고, 메모를 받을 때 AI에게 같이 보내요. 저장소 폴더나 `score.json`에는 남지 않아요.

이미 받은 메모는 그대로예요. 대표 사진을 넣고 다시 재려면 [메모 다시 받기]를 눌러요.

## 채점

1. 고양이 이름, 별명, 생김새를 적어요. 이 브라우저에만 저장돼요.
2. [메모 받기]를 누르고, 사진마다 누구, 행동, 자세를 [맞아요] [틀려요]로 골라요.
   - AI가 "모름"이라고 한 고양이는 "틀려요"로 시작해요. 맞다고 생각하면 바꿔요.
   - 사진에 있는데 AI가 적지 않은 고양이는 "빠뜨린 고양이"에 더해요. 누구, 행동, 자세가 모두 틀린 것으로 세요.
   - 어두운 사진은 "어두운 사진"에 표시해요. 누구인지 점수는 밝은 사진으로만 판정해요.
   - 대표 사진을 넣었거나 AI를 고친 뒤에는 [메모 다시 받기]로 모든 사진의 메모를 새로 받아요. 사진 채점만 지워지고,
     질문과 질문 채점, 고양이 정보, "어두운 사진" 표시는 남아요. 중간에 멈추면 남은 사진은 [메모 받기]로 이어서 받아요.
     `score.json`은 다시 채점하기 전까지 그대로라서, 비교하려면 채점하기 전에 다른 이름으로 복사해 두세요.
3. 질문 20개를 적고 바뀐 조건이 맞는지 골라요.
4. 맨 아래에서 결과를 봐요.

받은 메모, 채점, 질문은 새로 고침해도 남도록 이 브라우저에 저장돼요. [채점 처음부터 다시]를 눌러도 `score.json`은 남고, 다시 채점을 시작하면 새 결과로 바뀌어요.

## 끝내기

1. 채점 화면에서 [채점 처음부터 다시]를 눌러 이 브라우저에 남은 메모와 질문을 지워요. 고양이 정보와 대표 사진은 이 브라우저의 사이트 데이터를 지우면 없어져요.
2. 폰에서 보려고 Tailscale 주소(`tailscale serve`)를 열어 두었으면 닫아요. `tailscale serve status`에 8790이 없으면 닫힌 거예요.

   ```sh
   tailscale serve --https=8790 off
   ```
3. 시험 컨테이너와 네트워크를 지워요. 터미널에서 Ctrl+C로 이미 끝냈으면 첫 줄은 "No such container"가 나와요.

   ```sh
   docker stop photo-trial
   docker network rm photo-trial
   ```
4. 필요 없으면 `photo-trial` 폴더의 사진도 지워요.

`photo-ai`와 `cobrowse-photo-models` 볼륨은 통화 중 사진 찾기가 같이 쓰니 지우지 않아요.
