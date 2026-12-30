//! What may be an entry of the store, and the entries the app explains (SPEC 8.1, ADR-026).

use std::borrow::Cow;

use serde_json::{Map, Value};
use url::Url;

use crate::{
    access::{Refused, INVALID_INPUT},
    routes::conflict,
};

/// What an entry holds: one value, or an id with its password.
#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Key,
    Login,
}

impl Kind {
    pub fn of(text: &str) -> Option<Self> {
        [Self::Key, Self::Login]
            .into_iter()
            .find(|it| it.id() == text)
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Key => "key",
            Self::Login => "login",
        }
    }

    pub fn fields(self) -> &'static [&'static str] {
        match self {
            Self::Key => &["value"],
            Self::Login => &["id", "password"],
        }
    }
}

/// An entry that is explained before it is there.
pub struct Known<'a> {
    pub name: &'a str,
    pub kind: Kind,
    pub title: Cow<'a, str>,
    /// What the title does not already say.
    pub description: &'a str,
    /// The page where the user gets the key or logs in.
    pub url: &'a str,
    pub site: Option<&'a str>,
}

const VWORLD_KEY_PAGE: &str = "https://www.vworld.kr/mypo/mypo_apiKey_i001.do";

/// Those that come with the app, in the order of the tab.
pub const KNOWN: [Known; 5] = [
    Known {
        name: "VWORLD_KEY",
        kind: Kind::Key,
        title: Cow::Borrowed("브이월드 인증키"),
        description: "브이월드에 로그인한 뒤 인증키 발급에서 받습니다.",
        url: VWORLD_KEY_PAGE,
        site: None,
    },
    Known {
        name: "VWORLD_DOMAIN",
        kind: Kind::Key,
        title: Cow::Borrowed("브이월드 서비스 주소"),
        description: "인증키를 받을 때 적은 주소입니다. 키가 그 주소에 묶여 있을 때만 넣습니다.",
        url: VWORLD_KEY_PAGE,
        site: None,
    },
    Known {
        name: "DATA_GO_KR_KEY",
        kind: Kind::Key,
        title: Cow::Borrowed("공공데이터포털 인증키"),
        description: "쓰려는 API를 활용 신청한 뒤 마이페이지에서 일반 인증키를 확인합니다.",
        url: "https://www.data.go.kr/iim/main/mypageMain.do",
        site: None,
    },
    Known {
        name: "NGII_LOGIN",
        kind: Kind::Login,
        title: Cow::Borrowed("국토정보플랫폼 로그인"),
        description: "자료를 내려받을 때 에이전트가 이 아이디로 대신 로그인합니다.",
        url: "https://map.ngii.go.kr",
        site: Some("https://map.ngii.go.kr"),
    },
    Known {
        name: "LAW_OC",
        kind: Kind::Key,
        title: Cow::Borrowed("법제처 오픈API 인증값(OC)"),
        description: "오픈API를 활용 신청한 아이디입니다. 이메일이면 @ 앞부분만 넣습니다.",
        url: "https://open.law.go.kr",
        site: None,
    },
];

/// The row of a deploy token of one Cloudflare account, `CLOUDFLARE_API_TOKEN_<ACCOUNT>` (#209),
/// worked out from its name. That account's login and its other keys stay refused.
pub fn cloudflare_token(name: &str) -> Option<Known<'_>> {
    let account = name.strip_prefix("CLOUDFLARE_API_TOKEN_")?;
    let whole = account.len() <= 43 && !account.starts_with('_') && !account.is_empty();
    (whole && account.bytes().all(in_a_name)).then(|| Known {
        name,
        kind: Kind::Key,
        title: format!("Cloudflare 배포용 토큰 · {account}").into(),
        description:
            "그 Cloudflare 계정의 API 토큰입니다. 권한은 Workers 스크립트 편집과 R2 저장소 편집만 줍니다.",
        url: "https://dash.cloudflare.com/?to=/:account/api-tokens",
        site: None,
    })
}

const RESERVED_NAMES: [&str; 10] = [
    "ANTHROPIC_",
    "CLAUDE_",
    "OPENAI_",
    "CODEX_",
    "GITHUB_",
    "GH_",
    // Kept by wrangler and vercel themselves, through the 연결 rows (SPEC 8.7, ADR-029).
    "CLOUDFLARE_",
    "CF_",
    "VERCEL_",
    "ACCOUNTSWITCH_",
];
const RESERVED_HOSTS: [&str; 8] = [
    "claude.ai",
    "claude.com",
    "anthropic.com",
    "chatgpt.com",
    "openai.com",
    "github.com",
    "cloudflare.com",
    "vercel.com",
];

const VALUE_INVALID: &str = "SECRET_VALUE_INVALID";
const SITE_INVALID: &str = "SECRET_SITE_INVALID";

fn in_a_name(byte: u8) -> bool {
    matches!(byte, b'A'..=b'Z' | b'0'..=b'9' | b'_')
}

/// Whether it has the form of a name. One saved before its name was refused can still be removed.
pub fn is_name(text: &str) -> bool {
    (2..=64).contains(&text.len())
        && text.starts_with(|first: char| first.is_ascii_uppercase())
        && text.bytes().all(in_a_name)
}

/// What is to be saved, checked. Not `Debug`: it holds the values.
pub struct Entry<'a> {
    pub name: &'a str,
    pub kind: Kind,
    pub description: Option<&'a str>,
    pub site: Option<String>,
    /// Each field with its value.
    pub values: Vec<(&'static str, &'a str)>,
}

/// What the page sent to be saved: its fields are texts, and no longer than the page lets them be.
pub struct Sent<'a> {
    fields: &'a Map<String, Value>,
    name: &'a str,
    kind: Kind,
}

impl<'a> Sent<'a> {
    pub fn of(input: &'a Value) -> Result<Self, Refused> {
        let fields = input.as_object().ok_or(INVALID_INPUT)?;
        let fit = |(name, value): (&String, &Value)| {
            let most = match name.as_str() {
                "name" => 64,
                "kind" => 5,
                "description" => 200,
                "site" => 2048,
                "value" | "id" | "password" => 4096,
                _ => return false,
            };
            value.as_str().is_some_and(|it| it.chars().count() <= most)
        };
        if !fields.iter().all(fit) {
            return Err(INVALID_INPUT);
        }
        let text = |name| fields.get(name).and_then(Value::as_str);
        let kind = text("kind").and_then(Kind::of);
        Ok(Self {
            fields,
            name: text("name").ok_or(INVALID_INPUT)?,
            kind: kind.ok_or(INVALID_INPUT)?,
        })
    }

    /// The entry, or why it is none, in the order of the Node engine.
    pub fn entry(&self) -> Result<Entry<'a>, Refused> {
        let (name, kind) = (self.name, self.kind);
        if !is_name(name) {
            return Err(conflict("SECRET_NAME_INVALID"));
        }
        let token = cloudflare_token(name);
        if token.is_none() && RESERVED_NAMES.iter().any(|it| name.starts_with(it)) {
            return Err(conflict("SECRET_NAME_RESERVED"));
        }
        let known = KNOWN.into_iter().find(|it| it.name == name).or(token);
        if known.as_ref().is_some_and(|it| it.kind != kind) {
            return Err(conflict("SECRET_KIND_FIXED"));
        }
        // A known entry has its own.
        let description = self.text("description").filter(|_| known.is_none());
        let description = description.map(trim);
        if description.is_some_and(|it| length(it) > 200 || it.contains(['\r', '\n'])) {
            return Err(conflict(VALUE_INVALID));
        }
        let (site, values) = match kind {
            Kind::Key => (None, vec![("value", self.line("value", trim)?)]),
            Kind::Login => {
                let site = self.text("site").or(known.and_then(|it| it.site));
                let site = checked_site(site.ok_or(conflict(SITE_INVALID))?)?;
                let id = self.line("id", trim)?;
                // Exactly as typed: a password may begin or end with a space.
                let password = self.line("password", |it| it)?;
                (Some(site), vec![("id", id), ("password", password)])
            }
        };
        Ok(Entry {
            name,
            kind,
            description: description.filter(|it| !it.is_empty()),
            site,
            values,
        })
    }

    fn text(&self, field: &str) -> Option<&'a str> {
        self.fields.get(field)?.as_str()
    }

    fn line(&self, field: &str, cut: fn(&str) -> &str) -> Result<&'a str, Refused> {
        let text = self.text(field).map(cut).filter(|it| {
            let fits = (1..=4096).contains(&length(it));
            fits && !it.contains(['\r', '\n'])
        });
        text.ok_or(conflict(VALUE_INVALID))
    }
}

/// As JavaScript counts.
fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// As JavaScript trims.
fn trim(text: &str) -> &str {
    text.trim_matches(|it: char| it == '\u{feff}' || it.is_whitespace() && it != '\u{85}')
}

fn checked_site(site: &str) -> Result<String, Refused> {
    let invalid = conflict(SITE_INVALID);
    if length(site) > 2048 {
        return Err(invalid);
    }
    let url = Url::parse(trim(site)).map_err(|_| invalid)?;
    let signed_in = !url.username().is_empty() || url.password().is_some_and(|it| !it.is_empty());
    let host = url.host_str().unwrap_or_default();
    if url.scheme() != "https" || signed_in || host.is_empty() {
        return Err(invalid);
    }
    let within = |reserved: &&str| {
        let before = host.strip_suffix(*reserved);
        before.is_some_and(|it| it.is_empty() || it.ends_with('.'))
    };
    if RESERVED_HOSTS.iter().any(within) {
        return Err(conflict("SECRET_SITE_RESERVED"));
    }
    let site = url.as_str();
    Ok(site.strip_suffix('/').unwrap_or(site).to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spaces_are_those_of_javascript() {
        let spaces = "\t\n\u{b}\u{c}\r \u{a0}\u{1680}\u{2000}\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}\u{feff}";
        assert_eq!(trim(&format!("{spaces}가 나{spaces}")), "가 나");
        for kept in ["\u{85}", "\u{180e}", "\u{200b}", "\0"] {
            assert_eq!(trim(kept), kept);
        }
    }
}
