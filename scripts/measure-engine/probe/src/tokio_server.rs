//! The usual choice, to compare with: hyper on tokio, on one thread. What waits for a file or a
//! program runs on tokio's threads for blocking work.

use std::{convert::Infallible, io, net::TcpListener, sync::Arc};

use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    header::{HeaderMap, COOKIE, HOST, ORIGIN},
    server::conn::http1,
    service::service_fn,
    Response,
};
use hyper_util::rt::TokioIo;

use crate::app::{App, Request, MOST};

pub fn serve(listener: TcpListener, app: Arc<App>) -> io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .thread_stack_size(crate::STACK)
        .enable_all()
        .build()?;
    runtime.block_on(async {
        listener.set_nonblocking(true)?;
        let listener = tokio::net::TcpListener::from_std(listener)?;
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            let app = app.clone();
            tokio::spawn(async move {
                let _ = stream.set_nodelay(true);
                let service = service_fn(move |request| respond(request, app.clone()));
                let _ = http1::Builder::new()
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
    })
}

async fn respond(
    request: hyper::Request<Incoming>,
    app: Arc<App>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    let (parts, body) = request.into_parts();
    let Ok(body) = Limited::new(body, MOST).collect().await else {
        return Ok(Response::builder().status(413).body(Full::default()).unwrap());
    };
    let body = body.to_bytes();
    let reply = tokio::task::spawn_blocking(move || {
        app.answer(&Request {
            method: parts.method.as_str(),
            target: parts.uri.path_and_query().map_or("/", |both| both.as_str()),
            host: text(&parts.headers, HOST),
            origin: text(&parts.headers, ORIGIN),
            cookie: text(&parts.headers, COOKIE),
            body: &body,
        })
    })
    .await
    .expect("an answer");
    let mut response = Response::builder().status(reply.status);
    for (name, value) in &reply.headers {
        response = response.header(*name, value.as_ref());
    }
    let body = match reply.body {
        std::borrow::Cow::Borrowed(bytes) => Bytes::from_static(bytes),
        std::borrow::Cow::Owned(bytes) => bytes.into(),
    };
    Ok(response.body(Full::new(body)).expect("a response"))
}

fn text(headers: &HeaderMap, name: hyper::header::HeaderName) -> Option<&str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}
