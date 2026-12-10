// The behaviour the screen needs and Figma does not draw: the phone menu, and buttons that go somewhere.
(function () {
  var button = document.querySelector('.menu-button');
  var nav = button && button.closest('nav');
  if (button && nav) {
    button.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      button.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    nav.addEventListener('click', function (e) {
      if (e.target.closest('a')) {
        nav.classList.remove('is-open');
        button.setAttribute('aria-expanded', 'false');
      }
    });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button[data-target]');
    if (b) location.href = b.getAttribute('data-target');
  });
})();
