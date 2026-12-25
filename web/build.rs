use resvg::{
    tiny_skia::{Pixmap, Transform},
    usvg::{Options, Tree},
};
use std::{env, fs, path::PathBuf};
fn main() {
    let dir = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    println!("cargo:rerun-if-changed=../assets/systems");
    let mut code = String::from("fn logo(name:&str)->Option<&'static [u8]>{match name {");
    for entry in fs::read_dir("../assets/systems").unwrap() {
        let file = entry.unwrap().path();
        let system = file.file_stem().unwrap().to_str().unwrap();
        let dest = dir.join(format!("{system}.png"));
        if file.extension().unwrap() == "svg" {
            let tree =
                Tree::from_data(&fs::read(file.clone()).unwrap(), &Options::default()).unwrap();
            let mut pixels = Pixmap::new(64, 64).unwrap();
            let scale = 64. / tree.size().width().max(tree.size().height());
            resvg::render(
                &tree,
                Transform::from_scale(scale, scale),
                &mut pixels.as_mut(),
            );
            pixels.save_png(dest).unwrap()
        } else {
            fs::copy(&file, dest).unwrap();
        }
        code.push_str(&format!(
            "\"{system}\"=>Some(include_bytes!(\"{system}.png\")),"
        ));
    }
    code.push_str("_=>None}}");
    fs::write(dir.join("systems.rs"), code).unwrap();
}
