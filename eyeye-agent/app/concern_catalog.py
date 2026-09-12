"""Controlled, versioned observation topics; these are not diagnoses."""

CATALOG_VERSION = "1"
PROBLEMS = {
    "frequent_blink": {
        "id": "frequent_blink", "title": "频繁眨眼", "category": "日常表现",
        "description": "记录在哪些场景出现、持续多久，以及孩子自己的感受。",
        "observation_supported": True, "observation_label": "眨眼频率与有效观察覆盖",
        "metric": "blinks_per_min", "unit": "次/分", "event_kind": "frequent_blink",
    },
    "long_near_use": {
        "id": "long_near_use", "title": "连续用眼时间较长", "category": "用眼习惯",
        "description": "记录连续用眼的场景、时长，以及中间的休息情况。",
        "observation_supported": True, "observation_label": "每日屏幕时长与连续使用记录",
        "metric": "total_screen_min", "unit": "分钟", "event_kind": "long_near_use",
    },
    "close_distance": {
        "id": "close_distance", "title": "看东西距离较近", "category": "用眼习惯",
        "description": "补充孩子在看什么、什么时间出现，以及是否换过环境。",
        "observation_supported": True, "observation_label": "估算视距与有效观察覆盖",
        "metric": "avg_distance_cm", "unit": "cm", "event_kind": "close_distance",
    },
    "blurry": {
        "id": "blurry", "title": "孩子说看不清", "category": "孩子的感受",
        "description": "保留孩子原话，记录当时在看什么和具体发生时间。",
        "observation_supported": False, "observation_label": "由家长补充记录，当前无法自动识别这种感受",
        "metric": None, "unit": "", "event_kind": None,
    },
    "discomfort": {
        "id": "discomfort", "title": "揉眼或眼部不舒服", "category": "孩子的感受",
        "description": "描述实际看到的表现和孩子的感受，不自行填写诊断。",
        "observation_supported": False, "observation_label": "由家长补充记录，当前无法自动识别这种表现",
        "metric": None, "unit": "", "event_kind": None,
    },
}


def knowledge_for(problem_id: str | None) -> list[dict]:
    if problem_id not in PROBLEMS:
        return []
    return [{
        "id": "describe-observation", "title": "如何描述一次担心",
        "body": "记录时间、场景、具体表现和已经尝试的方法，帮助后续沟通。",
        "source": "EyeEye 原型内容库", "review_status": "pending",
    }, {
        "id": "exam-and-observation", "title": "检查单与行为数据",
        "body": "把检查原件与日常观察分开保存，专业判断以医生确认的检查为依据。",
        "source": "EyeEye 原型内容库", "review_status": "pending",
    }]
