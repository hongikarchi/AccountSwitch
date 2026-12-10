const imgMark = "http://localhost:3845/assets/mark.png";

export default function Contact() {
  return (
    <div className="bg-white relative size-full" data-node-id="3:2" data-name="page:contact">
      <div className="absolute bg-[#f4f1ea] h-[1080px] left-0 top-0 w-[1920px]" data-node-id="3:3" data-name="backdrop" />
      <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Bold'] font-bold leading-[1.25] left-[120px] text-[#1f2a2e] text-[72px] top-[90px] w-[800px]" data-node-id="3:4">
        문의
      </p>
      <div className="[word-break:break-word] absolute font-['Noto_Sans_KR:Regular'] font-normal leading-[0] left-[120px] text-[#1f2a2e] text-[34px] top-[260px] w-[900px]" data-node-id="3:5">
        <p className="leading-[1.25] mb-0">예시시 예시구 언덕길 12</p>
        <p className="leading-[1.25]">평일 10시부터 17시까지</p>
      </div>
      <a className="absolute bg-[#e9c46a] content-stretch cursor-pointer flex h-[88px] items-center justify-center left-[120px] overflow-clip rounded-[8px] top-[460px] w-[360px]" href="https://example.com/pavilion" data-node-id="3:6" target="_blank" data-name="link:site">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[normal] relative shrink-0 text-[#1f2a2e] text-[28px] text-left whitespace-nowrap" data-node-id="3:10">
          누리집 열기
        </p>
      </a>
      <div className="absolute bg-white content-stretch flex h-[88px] items-center justify-center left-[520px] overflow-clip rounded-[8px] top-[460px] w-[240px]" data-node-id="3:7" data-name="button:print">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[normal] relative shrink-0 text-[#1f2a2e] text-[28px] text-left whitespace-nowrap" data-node-id="3:11">
          인쇄
        </p>
      </div>
      <div className="absolute h-[200px] left-[1600px] top-[80px] w-[200px]" data-node-id="3:8" data-annotations="decorative" data-name="img:mark">
        <img alt="" className="absolute inset-0 max-w-none object-cover pointer-events-none size-full" src={imgMark} />
      </div>
      <a className="absolute bg-white content-stretch cursor-pointer flex h-[80px] items-center justify-center left-[120px] overflow-clip rounded-[8px] top-[900px] w-[240px]" data-node-id="3:9" data-name="link:home">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[normal] relative shrink-0 text-[#1f2a2e] text-[28px] text-left whitespace-nowrap" data-node-id="3:12">
          처음으로
        </p>
      </a>
    </div>
  );
}
