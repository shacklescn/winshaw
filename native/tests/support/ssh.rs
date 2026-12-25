use anyhow::Result;
use russh::{
    keys::PublicKey,
    server::{self, Auth, Msg, Session},
    Channel, ChannelId, Pty,
};
use std::collections::HashMap;
#[derive(Default)]
pub struct Fixture {
    pub stall_sftp: bool,
    channels: HashMap<ChannelId, Channel<Msg>>,
}
impl server::Handler for Fixture {
    type Error = anyhow::Error;
    async fn auth_password(&mut self, u: &str, p: &str) -> Result<Auth> {
        Ok(if u == "dev" && p == "test-only" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }
    async fn auth_publickey(&mut self, u: &str, _: &PublicKey) -> Result<Auth> {
        Ok(if u == "dev" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }
    async fn channel_open_session(&mut self, ch: Channel<Msg>, _: &mut Session) -> Result<bool> {
        self.channels.insert(ch.id(), ch);
        Ok(true)
    }
    async fn pty_request(
        &mut self,
        id: ChannelId,
        _: &str,
        _: u32,
        _: u32,
        _: u32,
        _: u32,
        _: &[(Pty, u32)],
        s: &mut Session,
    ) -> Result<()> {
        s.channel_success(id)?;
        Ok(())
    }
    async fn shell_request(&mut self, id: ChannelId, s: &mut Session) -> Result<()> {
        s.channel_success(id)?;
        s.data(id, "SSH ok")?;
        Ok(())
    }
    async fn exec_request(&mut self, id: ChannelId, _: &[u8], s: &mut Session) -> Result<()> {
        s.channel_success(id)?;
        s.data(id, "Linux\nID=ubuntu\n")?;
        s.eof(id)?;
        s.close(id)?;
        Ok(())
    }
    async fn subsystem_request(
        &mut self,
        id: ChannelId,
        name: &str,
        s: &mut Session,
    ) -> Result<()> {
        assert_eq!(name, "sftp");
        if self.stall_sftp {
            s.channel_success(id)?;
            return Ok(());
        }
        let ch = self.channels.remove(&id).unwrap();
        s.channel_success(id)?;
        tokio::spawn(async move {
            use std::process::Stdio;
            let exe = if cfg!(target_os = "macos") {
                "/usr/libexec/sftp-server"
            } else {
                "/usr/lib/openssh/sftp-server"
            };
            let mut p = tokio::process::Command::new(exe)
                .kill_on_drop(true)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let (mut r, mut w) = tokio::io::split(ch.into_stream());
            let mut input = p.stdin.take().unwrap();
            let mut out = p.stdout.take().unwrap();
            tokio::select! {_=tokio::io::copy(&mut r,&mut input)=>{},_=tokio::io::copy(&mut out,&mut w)=>{}}
        });
        Ok(())
    }
}
