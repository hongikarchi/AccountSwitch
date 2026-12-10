const imgSitePlan = "http://localhost:3845/assets/site-plan.svg";

export default function Plan() {
  return (
    <div className="bg-white relative size-full" data-node-id="2:2" data-name="page:plan">
      <div className="absolute bg-[#f4f1ea] h-[1080px] left-0 top-0 w-[1920px]" data-node-id="2:3" data-name="backdrop" />
      <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Bold'] font-bold leading-[1.25] left-[120px] text-[#1f2a2e] text-[72px] top-[90px] w-[800px]" data-node-id="2:4">
        배치도
      </p>
      <div className="absolute h-[720px] left-[120px] top-[240px] w-[1000px]" data-node-id="2:5" data-annotations="대지 배치도. 북쪽 진입로에서 가운데 전시관으로 이어지는 길" data-name="drawing:site-plan">
        <img alt="" className="absolute block inset-0 max-w-none size-full" src={imgSitePlan} />
      </div>
      <div className="absolute h-[300px] left-[1220px] top-[250px] w-[560px]" data-node-id="2:8" data-name="list:facts">
        <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Regular'] font-normal leading-[1.25] left-0 text-[#1f2a2e] text-[30px] top-0 w-[560px]" data-node-id="2:9">
          대지 면적 1,200㎡
        </p>
        <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Regular'] font-normal leading-[1.25] left-0 text-[#1f2a2e] text-[30px] top-[80px] w-[560px]" data-node-id="2:10">
          건물 1층, 240㎡
        </p>
        <p className="[word-break:break-word] absolute font-['Noto_Sans_KR:Regular'] font-normal leading-[1.25] left-0 text-[#1f2a2e] text-[30px] top-[160px] w-[560px]" data-node-id="2:11">
          진입은 북쪽 길에서
        </p>
      </div>
      <a className="absolute bg-[#e9c46a] content-stretch cursor-pointer flex h-[80px] items-center justify-center left-[1220px] overflow-clip rounded-[8px] top-[820px] w-[280px]" data-node-id="2:12" data-name="link:to-contact">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[normal] relative shrink-0 text-[#1f2a2e] text-[28px] text-left whitespace-nowrap" data-node-id="2:13">
          문의
        </p>
      </a>
      <a className="absolute bg-white content-stretch cursor-pointer flex h-[80px] items-center justify-center left-[1540px] overflow-clip rounded-[8px] top-[820px] w-[240px]" data-node-id="2:14" data-name="link:back-cover">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[normal] relative shrink-0 text-[#1f2a2e] text-[28px] text-left whitespace-nowrap" data-node-id="2:15">
          표지
        </p>
      </a>
    </div>
  );
}
