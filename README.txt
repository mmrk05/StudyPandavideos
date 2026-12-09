StudyPanda Videos - setup

Deploy this folder on a host such as Railway, Render or a VPS.
Use the included Dockerfile: it installs ffmpeg automatically, which is required.
Create a Volume/Disk and mount it at /data, otherwise videos are lost on restart.

Environment variable: ADMIN_PASSWORD=your-password

Admin: https://your-site/admin
  Choose a video and press Upload. Uploads are sent in chunks; if the connection
  drops, choose the same file and press Upload again to resume.
  After upload the video is processed automatically (fast start + browser-friendly format).
  "Copy link" becomes available once processing reaches 100%.
  For older videos, press "Optimize".

Optional: add ?w=Name to a share link to show a moving watermark with that name.
