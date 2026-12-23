// Keep browser, home screen and manifest paths in sync with the static routes.
export const icons = [
  {src:"/favicon.png",sizes:"64x64",type:"image/png"},
  {src:"/apple-touch-icon.png",sizes:"180x180",type:"image/png"},
  {src:"/messages.png",sizes:"496x496",type:"image/png"}
];

export const iconLinks = [
  `<link rel="icon" type="image/png" sizes="${icons[0].sizes}" href="${icons[0].src}">`,
  `<link rel="apple-touch-icon" sizes="${icons[1].sizes}" href="${icons[1].src}">`
].join("\n");
