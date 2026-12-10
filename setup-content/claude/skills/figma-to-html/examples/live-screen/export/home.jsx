const assetPathPrefix = "https://www.figma.com/api/mcp/asset/00000000-0000-0000-0000-000000000000";
const imgImgHeroDesk = `${assetPathPrefix}/37d03da762faf4e8.png`;

export default function PageHome() {
  return (
    <div className="bg-[var(--color\/bg\/page,#f7f5f0)] content-stretch flex flex-col items-start relative size-full" data-node-id="39:5" data-name="page:home">
      <div className="[word-break:break-word] content-stretch flex items-center justify-between overflow-clip px-[var(--space\/80,80px)] py-[var(--space\/24,24px)] relative shrink-0 text-[color:var(--color\/text\/primary,#1c2024)] w-full whitespace-nowrap" data-node-id="39:6" data-name="header:top">
        <p className="font-['Noto_Sans_KR:Bold'] font-bold leading-[32px] relative shrink-0 text-[22px]" data-node-id="39:7">
          달빛 노트
        </p>
        <div className="content-stretch cursor-pointer flex font-['Noto_Sans_KR:Medium'] font-medium gap-[var(--space\/32,32px)] items-center leading-[0] overflow-clip relative shrink-0 text-[16px]" data-node-id="39:8" data-name="nav:main">
          <button className="block relative shrink-0 text-left" data-node-id="39:9">
            <p className="leading-[24px]">기능</p>
          </button>
          <button className="block relative shrink-0 text-left" data-node-id="39:10">
            <p className="leading-[24px]">써 보기</p>
          </button>
          <a className="block relative shrink-0" href="https://example.com/docs" data-node-id="39:11" target="_blank">
            <p className="leading-[24px]">도움말</p>
          </a>
        </div>
      </div>
      <div className="content-stretch flex gap-[var(--space\/64,64px)] items-center overflow-clip px-[var(--space\/80,80px)] py-[var(--space\/96,96px)] relative shrink-0 w-full" data-node-id="39:12" data-name="hero">
        <div className="content-stretch flex flex-[1_0_0] flex-col gap-[var(--space\/24,24px)] items-start min-w-px overflow-clip relative" data-node-id="39:13" data-name="hero-copy">
          <div className="[word-break:break-word] font-['Noto_Sans_KR:Bold'] font-bold leading-[0] min-w-full relative shrink-0 text-[56px] text-[color:var(--color\/text\/primary,#1c2024)] w-[min-content]" data-node-id="39:14">
            <p className="leading-[70px] mb-0">흩어진 메모를</p>
            <p className="leading-[70px]">한곳에 모읍니다</p>
          </div>
          <p className="[word-break:break-word] font-['Noto_Sans_KR:Regular'] font-normal leading-[30px] min-w-full relative shrink-0 text-[18px] text-[color:var(--color\/text\/secondary,#5a646c)] w-[min-content]" data-node-id="39:15">
            회의 중에 적은 한 줄도, 길에서 떠올린 생각도 달빛 노트에 모아 두면 팀이 함께 찾아볼 수 있습니다.
          </p>
          <button className="bg-[var(--color\/bg\/accent,#2f5d50)] content-stretch cursor-pointer flex items-start overflow-clip px-[var(--space\/32,32px)] py-[var(--space\/16,16px)] relative rounded-[var(--radius\/8,8px)] shrink-0" data-node-id="39:16" data-name="button:start">
            <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[24px] relative shrink-0 text-[16px] text-[color:var(--color\/text\/on-accent,white)] text-left whitespace-nowrap" data-node-id="39:17">
              무료로 시작하기
            </p>
          </button>
        </div>
        <div className="h-[400px] relative rounded-[var(--radius\/12,12px)] shrink-0 w-[560px]" data-node-id="39:18" data-annotations="alt: 해 질 무렵 언덕 위에 선 작은 집" data-name="img:hero-desk">
          <img alt="" className="absolute inset-0 max-w-none object-cover pointer-events-none rounded-[var(--radius\/12,12px)] size-full" src={imgImgHeroDesk} />
        </div>
      </div>
      <div className="[word-break:break-word] content-stretch flex flex-col gap-[var(--space\/40,40px)] items-start overflow-clip p-[var(--space\/80,80px)] relative shrink-0 w-full" data-node-id="39:19" data-name="section:features">
        <p className="font-['Noto_Sans_KR:Bold'] font-bold leading-[48px] relative shrink-0 text-[36px] text-[color:var(--color\/text\/primary,#1c2024)] w-full" data-node-id="39:20">
          메모가 일이 되는 세 단계
        </p>
        <div className="content-stretch flex gap-[var(--space\/24,24px)] items-start overflow-clip relative shrink-0 w-full" data-node-id="39:21" data-name="list:steps">
          <div className="bg-[var(--color\/bg\/surface,white)] border border-[var(--color\/border\/default,#dedbd2)] border-solid content-stretch flex flex-[1_0_0] flex-col gap-[var(--space\/12,12px)] items-start min-w-px p-[var(--space\/24,24px)] relative rounded-[var(--radius\/12,12px)] self-stretch" data-node-id="39:22" data-name="item:step-capture">
            <p className="font-['Noto_Sans_KR:Bold'] font-bold leading-[32px] relative shrink-0 text-[22px] text-[color:var(--color\/text\/primary,#1c2024)] w-full" data-node-id="I39:22;39:3">
              바로 적기
            </p>
            <p className="font-['Noto_Sans_KR:Regular'] font-normal leading-[24px] relative shrink-0 text-[15px] text-[color:var(--color\/text\/secondary,#5a646c)] w-full" data-node-id="I39:22;39:4">
              떠오른 생각을 한 줄로 적습니다. 제목도 폴더도 나중에 정하면 됩니다.
            </p>
          </div>
          <div className="bg-[var(--color\/bg\/surface,white)] border border-[var(--color\/border\/default,#dedbd2)] border-solid content-stretch flex flex-[1_0_0] flex-col gap-[var(--space\/12,12px)] items-start min-w-px p-[var(--space\/24,24px)] relative rounded-[var(--radius\/12,12px)] self-stretch" data-node-id="39:25" data-name="item:step-sort">
            <p className="font-['Noto_Sans_KR:Bold'] font-bold leading-[32px] relative shrink-0 text-[22px] text-[color:var(--color\/text\/primary,#1c2024)] w-full" data-node-id="I39:25;39:3">
              저절로 모으기
            </p>
            <p className="font-['Noto_Sans_KR:Regular'] font-normal leading-[24px] relative shrink-0 text-[15px] text-[color:var(--color\/text\/secondary,#5a646c)] w-full" data-node-id="I39:25;39:4">
              비슷한 메모끼리 묶어 보여 줍니다. 찾는 시간이 줄어듭니다.
            </p>
          </div>
          <div className="bg-[var(--color\/bg\/surface,white)] border border-[var(--color\/border\/default,#dedbd2)] border-solid content-stretch flex flex-[1_0_0] flex-col gap-[var(--space\/12,12px)] items-start min-w-px p-[var(--space\/24,24px)] relative rounded-[var(--radius\/12,12px)] self-stretch" data-node-id="39:28" data-name="item:step-share">
            <p className="font-['Noto_Sans_KR:Bold'] font-bold leading-[32px] relative shrink-0 text-[22px] text-[color:var(--color\/text\/primary,#1c2024)] w-full" data-node-id="I39:28;39:3">
              함께 보기
            </p>
            <p className="font-['Noto_Sans_KR:Regular'] font-normal leading-[24px] relative shrink-0 text-[15px] text-[color:var(--color\/text\/secondary,#5a646c)] w-full" data-node-id="I39:28;39:4">
              묶은 메모를 팀에 보내면 모두가 같은 내용을 봅니다.
            </p>
          </div>
        </div>
      </div>
      <div className="bg-[var(--color\/bg\/surface,white)] content-stretch flex flex-col gap-[var(--space\/32,32px)] items-start overflow-clip p-[var(--space\/80,80px)] relative shrink-0 w-full" data-node-id="39:31" data-name="section:contact">
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Bold'] font-bold leading-[48px] min-w-full relative shrink-0 text-[36px] text-[color:var(--color\/text\/primary,#1c2024)] w-[min-content]" data-node-id="39:32">
          먼저 써 보세요
        </p>
        <p className="[word-break:break-word] font-['Noto_Sans_KR:Regular'] font-normal leading-[30px] min-w-full relative shrink-0 text-[18px] text-[color:var(--color\/text\/secondary,#5a646c)] w-[min-content]" data-node-id="39:33">
          이메일을 남기면 초대장을 보내 드립니다. 팀 이름은 나중에 바꿀 수 있습니다.
        </p>
        <div className="content-stretch flex flex-col gap-[var(--space\/16,16px)] items-start overflow-clip relative shrink-0 w-[480px]" data-node-id="39:34" data-name="form">
          <div className="content-stretch flex flex-col gap-[var(--space\/8,8px)] items-start overflow-clip relative shrink-0 w-full" data-node-id="39:35" data-name="field:email">
            <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[24px] relative shrink-0 text-[16px] text-[color:var(--color\/text\/primary,#1c2024)] whitespace-nowrap" data-node-id="39:36">
              이메일
            </p>
            <div className="bg-[var(--color\/bg\/page,#f7f5f0)] border border-[var(--color\/border\/default,#dedbd2)] border-solid content-stretch flex items-start overflow-clip px-[var(--space\/16,16px)] py-[var(--space\/12,12px)] relative rounded-[var(--radius\/8,8px)] shrink-0 w-full" data-node-id="39:37" data-name="email-input">
              <p className="[word-break:break-word] font-['Noto_Sans_KR:Regular'] font-normal leading-[30px] relative shrink-0 text-[18px] text-[color:var(--color\/text\/secondary,#5a646c)] whitespace-nowrap" data-node-id="39:38">
                이메일 주소를 여기에 적습니다
              </p>
            </div>
          </div>
          <div className="content-stretch flex flex-col gap-[var(--space\/8,8px)] items-start overflow-clip relative shrink-0 w-full" data-node-id="39:39" data-name="field:team">
            <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[24px] relative shrink-0 text-[16px] text-[color:var(--color\/text\/primary,#1c2024)] whitespace-nowrap" data-node-id="39:40">
              팀 이름
            </p>
            <div className="bg-[var(--color\/bg\/page,#f7f5f0)] border border-[var(--color\/border\/default,#dedbd2)] border-solid content-stretch flex items-start overflow-clip px-[var(--space\/16,16px)] py-[var(--space\/12,12px)] relative rounded-[var(--radius\/8,8px)] shrink-0 w-full" data-node-id="39:41" data-name="team-input">
              <p className="[word-break:break-word] font-['Noto_Sans_KR:Regular'] font-normal leading-[30px] relative shrink-0 text-[18px] text-[color:var(--color\/text\/secondary,#5a646c)] whitespace-nowrap" data-node-id="39:42">
                예: 디자인 팀
              </p>
            </div>
          </div>
          <div className="bg-[var(--color\/bg\/accent,#2f5d50)] content-stretch flex items-start overflow-clip px-[var(--space\/32,32px)] py-[var(--space\/16,16px)] relative rounded-[var(--radius\/8,8px)] shrink-0" data-node-id="39:43" data-name="button:send">
            <p className="[word-break:break-word] font-['Noto_Sans_KR:Medium'] font-medium leading-[24px] relative shrink-0 text-[16px] text-[color:var(--color\/text\/on-accent,white)] whitespace-nowrap" data-node-id="39:44">
              초대장 받기
            </p>
          </div>
        </div>
      </div>
      <div className="[word-break:break-word] content-stretch flex font-['Noto_Sans_KR:Regular'] font-normal items-center justify-between overflow-clip px-[var(--space\/80,80px)] py-[var(--space\/32,32px)] relative shrink-0 text-[15px] text-[color:var(--color\/text\/secondary,#5a646c)] w-full whitespace-nowrap" data-node-id="39:45" data-name="footer:foot">
        <p className="leading-[24px] relative shrink-0" data-node-id="39:46">
          달빛 노트는 지어낸 예시 서비스입니다.
        </p>
        <div className="content-stretch cursor-pointer flex gap-[var(--space\/24,24px)] items-start leading-[0] overflow-clip relative shrink-0" data-node-id="39:47" data-name="nav:foot-links">
          <a className="block relative shrink-0" href="https://example.com/terms" data-node-id="39:48" target="_blank">
            <p className="leading-[24px]">이용 약관</p>
          </a>
          <a className="block relative shrink-0" href="https://example.com/privacy" data-node-id="39:49" target="_blank">
            <p className="leading-[24px]">개인정보 처리</p>
          </a>
        </div>
      </div>
    </div>
  );
}
