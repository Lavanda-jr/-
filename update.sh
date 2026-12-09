git pull -q
unzip -oq homework-app.zip && cp -r homework-app/. . && rm -r homework-app homework-app.zip
git add -A && git commit -m "update" && git push
