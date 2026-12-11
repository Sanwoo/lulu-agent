//! 应用前后台状态与代际。
//!
//! 相机、设备相机与 IMU 都以「进入后台」为边界丢弃在途结果：代际一旦前进，
//! 旧代际启动的异步操作即使晚到也不能再改状态。三个模块共用同一份计数，
//! 因为前后台事件属于整个进程，而不是某一个设备。
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

static ACTIVE: AtomicBool = AtomicBool::new(true);
static EPOCH: AtomicU64 = AtomicU64::new(0);

pub fn is_active() -> bool {
    ACTIVE.load(Ordering::Acquire)
}

#[cfg_attr(not(any(target_os = "ios", target_os = "android")), allow(dead_code))]
pub fn epoch() -> u64 {
    EPOCH.load(Ordering::Acquire)
}

/// 原生层上报前后台切换，返回切换前的状态。
///
/// 进入后台必然推进代际（重复上报也推进），恢复前台本身不推进；
/// 正在等待的结果由调用方按返回的旧状态决定是否还需要额外推进。
pub fn set_active(active: bool) -> bool {
    let previous = ACTIVE.swap(active, Ordering::AcqRel);
    if !active {
        bump();
    }
    previous
}

pub fn bump() {
    EPOCH.fetch_add(1, Ordering::AcqRel);
}
