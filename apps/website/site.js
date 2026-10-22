'use strict';
const scenes = {
  garden: { image: 'garden.png', alt: '私家花园实拍，四块花圃、温室、茶桌与睡莲池', eyebrow: 'A GARDEN OF YOUR OWN', title: '留一块空白，给新的心意。', description: '种一棵树，添几朵花，把长椅放在喜欢的位置。花园的模样，由你一点点决定。' },
  library: { image: 'library.png', alt: '林间书屋开发版本实拍', eyebrow: 'A QUIET PLACE TO READ', title: '风翻过树叶，你翻过书页。', description: '走进林间书屋，找到阅读的角落。和孩子翻开一本书，读一段文字，聊一个刚刚想到的问题。' },
  beach: { image: 'beach.png', alt: '月牙沙滩开发版本实拍，浅海环绕沙滩、栈桥、椰树与遮阳伞', eyebrow: 'LITTLE THINGS BY THE SEA', title: '把脚步放慢，把发现装进口袋。', description: '沿着海岸走一走，听听海浪。试着发现沿途可以收集的小物件，为今天留下一个小小的纪念。' },
};
const options = [...document.querySelectorAll('[data-place]')];
options.forEach(button => button.addEventListener('click', () => {
  const scene = scenes[button.dataset.place];
  if (!scene) return;
  options.forEach(option => option.setAttribute('aria-pressed', String(option === button)));
  const img = document.getElementById('place-image');
  img.src = `assets/${scene.image}`;
  img.alt = scene.alt;
  document.getElementById('place-en').textContent = scene.eyebrow;
  document.getElementById('place-title').textContent = scene.title;
  document.getElementById('place-description').textContent = scene.description;
}));
