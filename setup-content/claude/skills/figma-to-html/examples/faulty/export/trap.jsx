const imgPhoto = "http://localhost:3845/assets/photo.png";

export default function Trap() {
  return (
    <div className="bg-white relative size-full" data-node-id="9:2" data-name="page:trap">
      <a className="absolute bg-[#f4f1ea] cursor-pointer h-[1080px] left-0 top-0 w-[1920px]" href="https://example.com/everything" data-node-id="9:3" target="_blank" data-name="link:everything">
        <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Bold'] font-bold leading-[1.25] left-[120px] text-[#1f2a2e] text-[72px] top-[120px] w-[900px]" data-node-id="9:4">
          잘못 만든 쪽
        </p>
        <div className="absolute h-[480px] left-[1080px] top-[200px] w-[640px]" data-node-id="9:5" data-name="Rectangle 7">
          <img alt="" className="absolute inset-0 max-w-none object-cover pointer-events-none size-full" src={imgPhoto} />
        </div>
      </a>
      <a className="absolute cursor-pointer h-[1080px] left-0 top-0 w-[1920px]" href="https://example.com/ghost" data-node-id="9:6" target="_blank" data-name="link:ghost" />
    </div>
  );
}
