// Пример 2 из TZ.md — макрос в строке JS (AIO)
const cmt = { innerHTML: "" };
cmt.innerHTML =
  '<div class="cmt-av"><img src="{{cdn}}/images/no-user-img.webp" alt=""></div>' +
  '<div class="cmt-body">' +
  '<div class="cmt-top">' +
  '<div class="cmt-name">Usuário</div>' +
  '<div class="cmt-time">agora</div>' +
  "</div>" +
  '<div class="cmt-text"></div>' +
  '<div class="cmt-actions">' +
  '<div class="cmt-like" onclick="toggleLike(this)">👍 <span class="cmt-like-n">0</span></div>' +
  '<div class="cmt-reply-btn">Responder</div>' +
  "</div>" +
  "</div>";
