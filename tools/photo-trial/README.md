# 고양이 사진 AI 시험 (10장)

AI가 우리 고양이를 알아보는지 직접 채점해 보는 화면이에요. 이 PC의 브라우저에서만 열려요.
사진, 메모, 질문은 이 PC 밖으로 나가지 않아요. `photo-trial/score.json`에는 **개수, 걸린 시간, 모델 이름**만 남아요.

## 준비

- AI 컨테이너(`photo-ai`)가 켜져 있고 모델을 이미 받아 둔 상태여야 해요.
  AI 컨테이너는 인터넷에 연결되지 않아서 스스로 모델을 받지 못해요. 모델은 따로 `cobrowse-photo-models` 볼륨에 받아 둬요.
- 저장소 폴더에서 `photo-trial` 폴더를 만들고 사진 10장을 넣어요. 따로 찍은 것, 둘이 같이 나온 것, 어두운 것을 섞어 주세요.
  JPG, PNG, WebP만 돼요. 아이폰의 HEIC 사진은 JPG로 저장해서 넣어 주세요.
  이 폴더는 git과 Docker 이미지에 들어가지 않아요.

## 실행

저장소 폴더에서 그대로 붙여 넣어요. 컨테이너를 만들고, AI 네트워크를 하나 더 붙인 다음, 켜는 순서예요.

```bash
mkdir -p photo-trial
docker create --rm -it --init --name photo-trial --user "$(id -u):$(id -g)" \
  -p 127.0.0.1:8790:8790 \
  -v "$PWD/tools/photo-trial:/w/tools/photo-trial:ro" \
  -v "$PWD/server/photos:/w/server/photos:ro" \
  -v "$PWD/server/package.json:/w/server/package.json:ro" \
  -v "$PWD/photo-trial:/w/photo-trial" \
  -e PHOTO_MODEL \
  node:20-bookworm-slim node /w/tools/photo-trial/run.js
docker network connect cobrowse-photo-ai photo-trial
docker start -ai photo-trial
```

브라우저에서 <http://127.0.0.1:8790> 을 열어요. 끝내려면 터미널에서 Ctrl+C를 눌러요.
중간에 실패해서 "이름이 이미 있다"고 나오면 `docker rm photo-trial` 을 한 뒤 다시 해요.

- `docker run` 한 번으로는 두 네트워크를 함께 붙일 수 없어서 세 줄로 나눠요.
- 컨테이너는 화면을 열 수 있게 보통 네트워크에, AI를 부를 수 있게 `cobrowse-photo-ai` 네트워크에 함께 붙어요.
  `.env`나 `data/`는 컨테이너에 넣지 않아요.
- 다른 모델로 재려면 앞에서 `export PHOTO_MODEL=qwen3-vl:4b-instruct` 를 하고 실행해요.

## 채점

1. 고양이 이름, 별명, 생김새를 적어요. 이 브라우저에만 저장돼요.
2. [메모 받기]를 누르고, 사진마다 누구, 행동, 자세를 [맞아요] [틀려요]로 골라요.
   - AI가 "모름"이라고 한 고양이는 "틀려요"로 시작해요. 맞다고 생각하면 바꿔요.
   - 사진에 있는데 AI가 적지 않은 고양이는 "빠뜨린 고양이"에 더해요. 누구, 행동, 자세가 모두 틀린 것으로 세요.
   - 어두운 사진은 "어두운 사진"에 표시해요. 누구인지 점수는 밝은 사진으로만 판정해요.
3. 질문 20개를 적고 바뀐 조건이 맞는지 골라요.
4. 맨 아래에서 결과를 봐요.

받은 메모, 채점, 질문은 새로 고침해도 남도록 이 브라우저에 저장돼요. 시험이 끝나면 [채점 처음부터 다시]를 눌러 지우고,
`photo-trial` 폴더의 사진도 필요 없으면 지워요.
