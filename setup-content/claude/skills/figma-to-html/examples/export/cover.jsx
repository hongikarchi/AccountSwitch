const imgLine1 = "http://localhost:3845/assets/line-1.svg";
const imgHero = "http://localhost:3845/assets/hero.png";

export default function Cover() {
  return (
    <div className="bg-white relative size-full" data-node-id="1:2" data-name="page:cover">
      <div className="absolute bg-[#1f2a2e] h-[1080px] left-0 top-0 w-[1920px]" data-node-id="1:3" data-name="backdrop" />
      <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Bold'] font-bold leading-[1.25] left-[120px] text-white text-[96px] top-[340px] w-[880px]" data-node-id="1:4">
        예시 파빌리온
      </p>
      <div className="absolute h-0 left-[120px] top-[502px] w-[400px]" data-node-id="1:9">
        <div className="absolute inset-[-4px_0_0_0]">
          <img alt="" className="block max-w-none size-full" src={imgLine1} />
        </div>
      </div>
      <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Regular'] font-normal leading-[1.25] left-[120px] text-white text-[36px] top-[540px] w-[880px]" data-node-id="1:5">
        언덕 위의 작은 전시관 제안
      </p>
      <div className="absolute h-[800px] left-[1080px] top-[140px] w-[720px]" data-node-id="1:6" data-annotations="언덕 아래에서 올려다본 전시관 모형 사진" data-name="img:hero">
        <img alt="" className="absolute inset-0 max-w-none object-cover pointer-events-none size-full" src={imgHero} />
      </div>
      <a className="absolute bg-[#e9c46a] content-stretch cursor-pointer flex h-[88px] items-center justify-center left-[120px] overflow-clip rounded-[8px] top-[700px] w-[320px]" data-node-id="1:7" data-name="link:to-plan">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[normal] relative shrink-0 text-[#1f2a2e] text-[28px] text-left whitespace-nowrap" data-node-id="1:8">
          배치도 보기
        </p>
      </a>
    </div>
  );
}
